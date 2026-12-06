import {
  Container,
  GlProgram,
  GpuProgram,
  Mesh,
  MeshGeometry,
  Shader,
  UniformGroup,
  Texture,
  type Renderer,
  type RenderTexture
} from 'pixi.js';

/**
 * The kaleidoscope's feedback pass: one full-cell quad whose shader resamples
 * the previous cell through the step's inverse affine transform, applies the
 * trail decay, tint, and desaturation, and writes the result premultiplied.
 *
 * The plumbing mirrors GIF Glitch's RegionPass (full-target quad, vPos in
 * target pixels, manual texel math) so the result does not depend on a
 * backend's filtering; the shader itself is kaleido-owned. Both sources must
 * stay in step: WGSL for WebGPU, GLSL ES 3.00 for WebGL.
 */

/** WGSL prelude: Pixi's global uniforms at group 0 and the vertex entry point. */
const QUAD_WGSL = /* wgsl */ `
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

fn texelOrClear(tex: texture_2d<f32>, p: vec2<i32>) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(tex));
  if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) {
    return vec4<f32>(0.0);
  }
  return textureLoad(tex, p, 0);
}

// Bilinear read at texel-space position q (texel centres at .5), transparent outside.
fn bilinearClear(tex: texture_2d<f32>, q: vec2<f32>) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(tex));
  let g = q - 0.5;
  let i = floor(g);
  let f = g - i;
  let i0 = vec2<i32>(i);
  let a = texelOrClear(tex, i0);
  let b = texelOrClear(tex, i0 + vec2<i32>(1, 0));
  let c = texelOrClear(tex, i0 + vec2<i32>(0, 1));
  let d = texelOrClear(tex, i0 + vec2<i32>(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Round to 8 bits ourselves, so storage never depends on a backend's conversion.
fn quantize8(c: vec4<f32>) -> vec4<f32> {
  return floor(clamp(c, vec4<f32>(0.0), vec4<f32>(1.0)) * 255.0 + 0.5) / 255.0;
}
`;

const QUAD_GLSL_VERTEX = /* glsl */ `#version 300 es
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

/** GLSL counterparts of the WGSL helpers; pasted into the fragment source. */
const QUAD_GLSL_HELPERS = /* glsl */ `
vec4 texelOrClear(sampler2D tex, ivec2 p) {
  ivec2 size = textureSize(tex, 0);
  if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) return vec4(0.0);
  return texelFetch(tex, p, 0);
}

vec4 bilinearClear(sampler2D tex, vec2 q) {
  ivec2 size = textureSize(tex, 0);
  vec2 g = q - 0.5;
  vec2 i = floor(g);
  vec2 f = g - i;
  ivec2 i0 = ivec2(i);
  vec4 a = texelOrClear(tex, i0);
  vec4 b = texelOrClear(tex, i0 + ivec2(1, 0));
  vec4 c = texelOrClear(tex, i0 + ivec2(0, 1));
  vec4 d = texelOrClear(tex, i0 + ivec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec4 quantize8(vec4 c) {
  return floor(clamp(c, vec4(0.0), vec4(1.0)) * 255.0 + 0.5) / 255.0;
}
`;

const wgslSource = /* wgsl */ `${QUAD_WGSL}
struct FeedbackUniforms {
  // Rows of the inverse content matrix, mapping target cell px to source px.
  uInv0: vec4<f32>,
  uInv1: vec4<f32>,
  uLook: vec4<f32>, // trail, desaturate, tintStrength, unused
  uTint: vec4<f32>, // tint rgb, unused
};

@group(1) @binding(0) var<uniform> feedbackUniforms: FeedbackUniforms;
@group(2) @binding(0) var uFeedback: texture_2d<f32>;

@fragment
fn mainFragment(@location(0) vPos: vec2<f32>) -> @location(0) vec4<f32> {
  let u = feedbackUniforms;
  let p = vPos + vec2<f32>(0.5, 0.5);
  let src = vec2<f32>(
    u.uInv0.x * p.x + u.uInv0.y * p.y + u.uInv0.z,
    u.uInv1.x * p.x + u.uInv1.y * p.y + u.uInv1.z
  );
  var c = bilinearClear(uFeedback, src);
  let luma = dot(c.rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  c = vec4<f32>(mix(c.rgb, vec3<f32>(luma), u.uLook.y), c.a);
  c = vec4<f32>(mix(c.rgb, c.rgb * u.uTint.rgb, u.uLook.z), c.a);
  return quantize8(c * u.uLook.x);
}
`;

const glslFragment = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 vPos;
out vec4 finalColor;

uniform vec4 uInv0;
uniform vec4 uInv1;
uniform vec4 uLook;
uniform vec4 uTint;
uniform sampler2D uFeedback;
${QUAD_GLSL_HELPERS}

void main(void) {
  vec2 p = vPos + vec2(0.5, 0.5);
  vec2 src = vec2(
    uInv0.x * p.x + uInv0.y * p.y + uInv0.z,
    uInv1.x * p.x + uInv1.y * p.y + uInv1.z
  );
  vec4 c = bilinearClear(uFeedback, src);
  float luma = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
  c = vec4(mix(c.rgb, vec3(luma), uLook.y), c.a);
  c = vec4(mix(c.rgb, c.rgb * uTint.rgb, uLook.z), c.a);
  finalColor = quantize8(c * uLook.x);
}
`;

export interface FeedbackPassInput {
  /** Inverse content matrix rows, target cell px -> source cell px. */
  inv: [number, number, number, number, number, number];
  trail: number;
  desaturate: number;
  tint: [number, number, number];
  tintStrength: number;
  /** The previous cell; must not be the target. */
  feedback: RenderTexture;
}

/** One reusable feedback pass, shared by a renderer's preview and export sessions. */
export class KaleidoFeedbackPass {
  // Order must match the WGSL FeedbackUniforms struct.
  private readonly uniforms = new UniformGroup({
    uInv0: { value: new Float32Array(4), type: 'vec4<f32>' },
    uInv1: { value: new Float32Array(4), type: 'vec4<f32>' },
    uLook: { value: new Float32Array(4), type: 'vec4<f32>' },
    uTint: { value: new Float32Array(4), type: 'vec4<f32>' }
  });
  private readonly root = new Container();
  private readonly mesh: Mesh<MeshGeometry, Shader>;
  private readonly geometry: MeshGeometry;
  private readonly shader: Shader;
  private quadSize = -1;

  constructor(name: string) {
    const empty = Texture.EMPTY.source;
    this.shader = new Shader({
      gpuProgram: GpuProgram.from({
        name,
        vertex: { source: wgslSource, entryPoint: 'mainVertex' },
        fragment: { source: wgslSource, entryPoint: 'mainFragment' }
      }),
      glProgram: GlProgram.from({ name, vertex: QUAD_GLSL_VERTEX, fragment: glslFragment }),
      resources: {
        feedbackUniforms: this.uniforms,
        uFeedback: empty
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

  /** Clear `target` and cover its `size` × `size` pixels with the feedback step. */
  run(renderer: Renderer, target: RenderTexture, size: number, input: FeedbackPassInput): void {
    if (size !== this.quadSize) {
      this.quadSize = size;
      const quad = new Float32Array([0, 0, size, 0, size, size, 0, size]);
      this.geometry.positions = quad;
      this.geometry.uvs = quad.slice();
    }
    const u = this.uniforms.uniforms;
    u.uInv0.set([input.inv[0], input.inv[1], input.inv[2], 0]);
    u.uInv1.set([input.inv[3], input.inv[4], input.inv[5], 0]);
    u.uLook.set([input.trail, input.desaturate, input.tintStrength, 0]);
    u.uTint.set([input.tint[0], input.tint[1], input.tint[2], 0]);
    this.uniforms.update();
    this.shader.resources.uFeedback = input.feedback.source;
    renderer.render({ container: this.root, target, clear: true });
    this.shader.resources.uFeedback = Texture.EMPTY.source;
  }

  destroy(): void {
    this.root.destroy({ children: true });
    this.geometry.destroy();
    this.shader.destroy();
  }
}

/** Multiply a #rrggbb color into normalized 0..1 rgb. */
export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
