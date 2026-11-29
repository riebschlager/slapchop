import {
  BufferImageSource,
  Container,
  GlProgram,
  GpuProgram,
  Mesh,
  MeshGeometry,
  Shader,
  Texture,
  type Renderer,
  type RenderTexture,
  type UniformGroup
} from 'pixi.js';

/**
 * A full-target quad through a custom shader, for GIF Glitch's offscreen
 * passes. The vertex stage hands the fragment its target pixel position as
 * `vPos` (floor it for the pixel index), the same on both backends.
 *
 * Textures are bound only for the duration of `run`. Pixi destroys a bind
 * group when one of its textures is destroyed, and the next bind then throws,
 * so a pass must never keep holding feedback or GIF textures between uses.
 */

/** WGSL prelude: Pixi's global uniforms at group 0 and the vertex entry point. */
export const REGION_PASS_WGSL = /* wgsl */ `
struct GlobalUniforms {
  uProjectionMatrix: mat3x3<f32>,
  uWorldTransformMatrix: mat3x3<f32>,
  uWorldColorAlpha: vec4<f32>,
  uResolution: vec2<f32>,
};

@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;

struct VSOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) vPos: vec2<f32>,
};

@vertex
fn mainVertex(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VSOutput {
  let clip = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * vec3<f32>(aPosition, 1.0);
  return VSOutput(vec4<f32>(clip.xy, 0.0, 1.0), aUV);
}

// Bilinear read at texel-space position q (texel centres at .5), clamped to the edge.
fn bilinearClamp(tex: texture_2d<f32>, q: vec2<f32>) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(tex));
  let g = q - 0.5;
  let i = floor(g);
  let f = g - i;
  let i0 = clamp(vec2<i32>(i), vec2<i32>(0), size - 1);
  let i1 = clamp(vec2<i32>(i) + 1, vec2<i32>(0), size - 1);
  let a = textureLoad(tex, vec2<i32>(i0.x, i0.y), 0);
  let b = textureLoad(tex, vec2<i32>(i1.x, i0.y), 0);
  let c = textureLoad(tex, vec2<i32>(i0.x, i1.y), 0);
  let d = textureLoad(tex, vec2<i32>(i1.x, i1.y), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

fn texelOrClear(tex: texture_2d<f32>, p: vec2<i32>) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(tex));
  if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) {
    return vec4<f32>(0.0);
  }
  return textureLoad(tex, p, 0);
}

// Round to 8 bits ourselves, so storage never depends on a backend's conversion.
fn quantize8(c: vec4<f32>) -> vec4<f32> {
  return floor(clamp(c, vec4<f32>(0.0), vec4<f32>(1.0)) * 255.0 + 0.5) / 255.0;
}
`;

export const REGION_PASS_GLSL_VERTEX = /* glsl */ `#version 300 es
precision highp float;

in vec2 aPosition;
in vec2 aUV;
out vec2 vPos;

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;

void main(void) {
  vec3 clip = uProjectionMatrix * uWorldTransformMatrix * vec3(aPosition, 1.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
  vPos = aUV;
}
`;

/** GLSL counterparts of the WGSL prelude's helpers; paste after the fragment's declarations. */
export const REGION_PASS_GLSL_HELPERS = /* glsl */ `
vec4 bilinearClamp(sampler2D tex, vec2 q) {
  ivec2 size = textureSize(tex, 0);
  vec2 g = q - 0.5;
  vec2 i = floor(g);
  vec2 f = g - i;
  ivec2 i0 = clamp(ivec2(i), ivec2(0), size - 1);
  ivec2 i1 = clamp(ivec2(i) + 1, ivec2(0), size - 1);
  vec4 a = texelFetch(tex, ivec2(i0.x, i0.y), 0);
  vec4 b = texelFetch(tex, ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(tex, ivec2(i0.x, i1.y), 0);
  vec4 d = texelFetch(tex, ivec2(i1.x, i1.y), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec4 texelOrClear(sampler2D tex, ivec2 p) {
  ivec2 size = textureSize(tex, 0);
  if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) return vec4(0.0);
  return texelFetch(tex, p, 0);
}

vec4 quantize8(vec4 c) {
  return floor(clamp(c, 0.0, 1.0) * 255.0 + 0.5) / 255.0;
}
`;

/** An RGBA8 texture of raw bytes (packed integers, not colour), sampled only with exact texel fetches. */
export function createDataTexture(data: Uint8Array, width: number, height: number): Texture {
  return new Texture({
    source: new BufferImageSource({
      resource: data,
      width,
      height,
      format: 'rgba8unorm',
      // Premultiplying would corrupt the bytes.
      alphaMode: 'no-premultiply-alpha',
      scaleMode: 'nearest',
      autoGarbageCollect: false
    })
  });
}

export class RegionPass {
  private readonly root = new Container();
  private readonly mesh: Mesh<MeshGeometry, Shader>;
  private readonly geometry: MeshGeometry;
  private readonly shader: Shader;
  private quadW = -1;
  private quadH = -1;

  /**
   * `wgsl` is the full WGSL source (REGION_PASS_WGSL plus the fragment's
   * declarations and `mainFragment`); `uniformsName` must equal its
   * `var<uniform>` name. `textures` lists the texture bindings by name.
   */
  constructor(
    name: string,
    wgsl: string,
    glslFragment: string,
    uniformsName: string,
    uniforms: UniformGroup,
    private readonly textures: readonly string[]
  ) {
    const empty = Texture.EMPTY.source;
    this.shader = new Shader({
      gpuProgram: GpuProgram.from({
        name,
        vertex: { source: wgsl, entryPoint: 'mainVertex' },
        fragment: { source: wgsl, entryPoint: 'mainFragment' }
      }),
      glProgram: GlProgram.from({ name, vertex: REGION_PASS_GLSL_VERTEX, fragment: glslFragment }),
      resources: {
        [uniformsName]: uniforms,
        ...Object.fromEntries(textures.map(t => [t, empty]))
      }
    });
    // Positions and UVs are both target pixels: the vertex shader projects
    // the first and hands the second to the fragment.
    this.geometry = new MeshGeometry({
      positions: new Float32Array(8),
      uvs: new Float32Array(8),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3])
    });
    this.mesh = new Mesh({ geometry: this.geometry, shader: this.shader });
    this.root.addChild(this.mesh);
  }

  /**
   * Clear `target` and cover its `width` × `height` pixels with the shader.
   * Update the uniform group before calling.
   */
  run(renderer: Renderer, target: RenderTexture, width: number, height: number, textures: Readonly<Record<string, Texture>>): void {
    if (width !== this.quadW || height !== this.quadH) {
      this.quadW = width;
      this.quadH = height;
      const quad = new Float32Array([0, 0, width, 0, width, height, 0, height]);
      this.geometry.positions = quad;
      this.geometry.uvs = quad.slice();
    }
    const res = this.shader.resources;
    for (const name of this.textures) res[name] = (textures[name] ?? Texture.EMPTY).source;
    renderer.render({ container: this.root, target, clear: true });
    for (const name of this.textures) res[name] = Texture.EMPTY.source;
  }

  destroy(): void {
    this.root.destroy({ children: true });
    this.geometry.destroy();
    this.shader.destroy();
  }
}
