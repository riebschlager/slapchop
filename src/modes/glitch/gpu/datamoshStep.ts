import { Container, GlProgram, GpuProgram, Mesh, MeshGeometry, Shader, Texture, UniformGroup, type Renderer, type RenderTexture } from 'pixi.js';
import type { LayerBounds, PixelRect } from '../layout';
import { MAX_MOTION_FRACTION } from '../layout';
import { MOTION_ZERO } from '../motionPacking';

/**
 * The datamosh P-frame step, in a layer's feedback-region pixel space:
 *
 *   mv       = motion(p), bilinear between motion cells, rotated with the layer
 *   warped   = feedback(p - mv), bilinear, clamped to the region
 *   residual = cur(p) - prev(p - mv), the incoming GIF against its own
 *              motion-compensated previous frame, never stored
 *   out      = quantize8(clamp(warped + residualGain * residual))
 *
 * Every read is an exact texel fetch with the bilinear weights computed here,
 * so the result doesn't depend on a backend's filtering precision or on the
 * feedback textures' nearest sampler. Colours stay premultiplied, as Pixi
 * stores them; outside the GIF quad, cur and prev read as transparent.
 *
 * Both sources must stay in step: WGSL for WebGPU, GLSL ES 3.00 for WebGL.
 */

const MOTION_DECODE = `${MOTION_ZERO.toFixed(1)}`;

const wgslSource = /* wgsl */ `
struct GlobalUniforms {
  uProjectionMatrix: mat3x3<f32>,
  uWorldTransformMatrix: mat3x3<f32>,
  uWorldColorAlpha: vec4<f32>,
  uResolution: vec2<f32>,
};

struct DatamoshUniforms {
  uRegion: vec4<f32>,
  uLayer: vec4<f32>,
  uRot: vec4<f32>,
  uGrid: vec4<f32>,
};

@group(0) @binding(0) var<uniform> globalUniforms: GlobalUniforms;
@group(1) @binding(0) var<uniform> datamoshUniforms: DatamoshUniforms;
@group(1) @binding(1) var uMotion: texture_2d<f32>;
@group(2) @binding(0) var uFeedback: texture_2d<f32>;
@group(3) @binding(0) var uCur: texture_2d<f32>;
@group(3) @binding(1) var uPrev: texture_2d<f32>;

struct VSOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) vPos: vec2<f32>,
};

@vertex
fn mainVertex(@location(0) aPosition: vec2<f32>, @location(1) aUV: vec2<f32>) -> VSOutput {
  let clip = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * vec3<f32>(aPosition, 1.0);
  return VSOutput(vec4<f32>(clip.xy, 0.0, 1.0), aUV);
}

// Output pixel -> the layer's GIF UV; outside [0, 1) is off the GIF.
fn layerUv(p: vec2<f32>) -> vec2<f32> {
  let u = datamoshUniforms;
  let d = p - u.uLayer.xy;
  return vec2<f32>(
    (d.x * u.uRot.x + d.y * u.uRot.y) / u.uLayer.z + 0.5,
    (-d.x * u.uRot.y + d.y * u.uRot.x) / u.uLayer.w + 0.5
  );
}

fn decodeMotion(t: vec4<f32>) -> vec2<f32> {
  let b = floor(t * 255.0 + 0.5);
  return (vec2<f32>(b.x * 256.0 + b.y, b.z * 256.0 + b.w) - ${MOTION_DECODE}) / 32767.0 * datamoshUniforms.uGrid.z;
}

// Motion at a GIF UV as fractions of the GIF's size, bilinear between cell centres.
fn motionAt(uv: vec2<f32>) -> vec2<f32> {
  if (uv.x < 0.0 || uv.x >= 1.0 || uv.y < 0.0 || uv.y >= 1.0) {
    return vec2<f32>(0.0);
  }
  let grid = datamoshUniforms.uGrid.xy;
  let g = uv * grid - 0.5;
  let i = floor(g);
  let f = g - i;
  let hi = vec2<i32>(grid) - 1;
  let i0 = clamp(vec2<i32>(i), vec2<i32>(0), hi);
  let i1 = clamp(vec2<i32>(i) + 1, vec2<i32>(0), hi);
  let a = decodeMotion(textureLoad(uMotion, vec2<i32>(i0.x, i0.y), 0));
  let b = decodeMotion(textureLoad(uMotion, vec2<i32>(i1.x, i0.y), 0));
  let c = decodeMotion(textureLoad(uMotion, vec2<i32>(i0.x, i1.y), 0));
  let d = decodeMotion(textureLoad(uMotion, vec2<i32>(i1.x, i1.y), 0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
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

fn texelOrClear(tex: texture_2d<f32>, p: vec2<i32>, size: vec2<i32>) -> vec4<f32> {
  if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) {
    return vec4<f32>(0.0);
  }
  return textureLoad(tex, p, 0);
}

// Bilinear read at a UV, transparent outside the texture.
fn bilinearClear(tex: texture_2d<f32>, uv: vec2<f32>) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(tex));
  let g = uv * vec2<f32>(size) - 0.5;
  let i = floor(g);
  let f = g - i;
  let i0 = vec2<i32>(i);
  let a = texelOrClear(tex, i0, size);
  let b = texelOrClear(tex, i0 + vec2<i32>(1, 0), size);
  let c = texelOrClear(tex, i0 + vec2<i32>(0, 1), size);
  let d = texelOrClear(tex, i0 + vec2<i32>(1, 1), size);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

@fragment
fn mainFragment(@location(0) vPos: vec2<f32>) -> @location(0) vec4<f32> {
  let u = datamoshUniforms;
  let local = floor(vPos) + 0.5;
  let p = local + u.uRegion.xy;
  let uv = layerUv(p);
  let m = motionAt(uv) * u.uLayer.zw;
  let mv = vec2<f32>(m.x * u.uRot.x - m.y * u.uRot.y, m.x * u.uRot.y + m.y * u.uRot.x) * u.uRot.z;

  var color = bilinearClamp(uFeedback, local - mv);
  if (u.uRot.w > 0.0) {
    let residual = bilinearClear(uCur, uv) - bilinearClear(uPrev, layerUv(p - mv));
    color = color + u.uRot.w * residual;
  }
  color = clamp(color, vec4<f32>(0.0), vec4<f32>(1.0));
  color = vec4<f32>(min(color.rgb, vec3<f32>(color.a)), color.a);
  return floor(color * 255.0 + 0.5) / 255.0;
}
`;

const glslVertex = /* glsl */ `#version 300 es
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

const glslFragment = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 vPos;
out vec4 finalColor;

uniform vec4 uRegion;
uniform vec4 uLayer;
uniform vec4 uRot;
uniform vec4 uGrid;
uniform sampler2D uMotion;
uniform sampler2D uFeedback;
uniform sampler2D uCur;
uniform sampler2D uPrev;

vec2 layerUv(vec2 p) {
  vec2 d = p - uLayer.xy;
  return vec2(
    (d.x * uRot.x + d.y * uRot.y) / uLayer.z + 0.5,
    (-d.x * uRot.y + d.y * uRot.x) / uLayer.w + 0.5
  );
}

vec2 decodeMotion(vec4 t) {
  vec4 b = floor(t * 255.0 + 0.5);
  return (vec2(b.x * 256.0 + b.y, b.z * 256.0 + b.w) - ${MOTION_DECODE}) / 32767.0 * uGrid.z;
}

vec2 motionAt(vec2 uv) {
  if (uv.x < 0.0 || uv.x >= 1.0 || uv.y < 0.0 || uv.y >= 1.0) return vec2(0.0);
  vec2 g = uv * uGrid.xy - 0.5;
  vec2 i = floor(g);
  vec2 f = g - i;
  ivec2 hi = ivec2(uGrid.xy) - 1;
  ivec2 i0 = clamp(ivec2(i), ivec2(0), hi);
  ivec2 i1 = clamp(ivec2(i) + 1, ivec2(0), hi);
  vec2 a = decodeMotion(texelFetch(uMotion, ivec2(i0.x, i0.y), 0));
  vec2 b = decodeMotion(texelFetch(uMotion, ivec2(i1.x, i0.y), 0));
  vec2 c = decodeMotion(texelFetch(uMotion, ivec2(i0.x, i1.y), 0));
  vec2 d = decodeMotion(texelFetch(uMotion, ivec2(i1.x, i1.y), 0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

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

vec4 texelOrClear(sampler2D tex, ivec2 p, ivec2 size) {
  if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) return vec4(0.0);
  return texelFetch(tex, p, 0);
}

vec4 bilinearClear(sampler2D tex, vec2 uv) {
  ivec2 size = textureSize(tex, 0);
  vec2 g = uv * vec2(size) - 0.5;
  vec2 i = floor(g);
  vec2 f = g - i;
  ivec2 i0 = ivec2(i);
  vec4 a = texelOrClear(tex, i0, size);
  vec4 b = texelOrClear(tex, i0 + ivec2(1, 0), size);
  vec4 c = texelOrClear(tex, i0 + ivec2(0, 1), size);
  vec4 d = texelOrClear(tex, i0 + ivec2(1, 1), size);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main(void) {
  vec2 local = floor(vPos) + 0.5;
  vec2 p = local + uRegion.xy;
  vec2 uv = layerUv(p);
  vec2 m = motionAt(uv) * uLayer.zw;
  vec2 mv = vec2(m.x * uRot.x - m.y * uRot.y, m.x * uRot.y + m.y * uRot.x) * uRot.z;

  vec4 color = bilinearClamp(uFeedback, local - mv);
  if (uRot.w > 0.0) {
    vec4 residual = bilinearClear(uCur, uv) - bilinearClear(uPrev, layerUv(p - mv));
    color += uRot.w * residual;
  }
  color = clamp(color, 0.0, 1.0);
  color.rgb = min(color.rgb, vec3(color.a));
  finalColor = floor(color * 255.0 + 0.5) / 255.0;
}
`;

export interface DatamoshStepInput {
  /** Output-pixel rect that `feedback` and the target cover. */
  region: PixelRect;
  bounds: LayerBounds;
  /** Feedback before this step; must not be the target. */
  feedback: RenderTexture;
  /** Packed motion for the incoming frame (see motionPacking.ts) and its grid size. */
  motion: Texture;
  motionCols: number;
  motionRows: number;
  /** Multiplier from motion vectors to output pixels; 0 disables the warp. */
  strength: number;
  /** The incoming GIF's current and previous frames; null skips the residual. */
  cur: Texture | null;
  prev: Texture | null;
  residualGain: number;
}

/**
 * One reusable step pass: a region-sized quad through the datamosh shader.
 * Textures are bound only for the duration of `run`, so the shader's bind
 * groups never hold a feedback texture that is later destroyed (Pixi kills a
 * bind group whose member texture is destroyed, and the next bind then throws).
 */
export class DatamoshStep {
  private readonly root = new Container();
  private readonly mesh: Mesh<MeshGeometry, Shader>;
  private readonly geometry: MeshGeometry;
  private readonly shader: Shader;
  private readonly uniforms: UniformGroup<{
    uRegion: { value: Float32Array; type: 'vec4<f32>' };
    uLayer: { value: Float32Array; type: 'vec4<f32>' };
    uRot: { value: Float32Array; type: 'vec4<f32>' };
    uGrid: { value: Float32Array; type: 'vec4<f32>' };
  }>;
  private quadW = -1;
  private quadH = -1;

  constructor() {
    // Order must match the WGSL DatamoshUniforms struct.
    this.uniforms = new UniformGroup({
      uRegion: { value: new Float32Array(4), type: 'vec4<f32>' },
      uLayer: { value: new Float32Array(4), type: 'vec4<f32>' },
      uRot: { value: new Float32Array(4), type: 'vec4<f32>' },
      uGrid: { value: new Float32Array(4), type: 'vec4<f32>' }
    });
    const empty = Texture.EMPTY.source;
    this.shader = new Shader({
      gpuProgram: GpuProgram.from({
        name: 'glitch-datamosh-step',
        vertex: { source: wgslSource, entryPoint: 'mainVertex' },
        fragment: { source: wgslSource, entryPoint: 'mainFragment' }
      }),
      glProgram: GlProgram.from({ name: 'glitch-datamosh-step', vertex: glslVertex, fragment: glslFragment }),
      resources: {
        datamoshUniforms: this.uniforms,
        uMotion: empty,
        uFeedback: empty,
        uCur: empty,
        uPrev: empty
      }
    });
    // Positions and UVs are both target pixels: the vertex shader projects
    // the first and hands the second to the fragment as its pixel position.
    this.geometry = new MeshGeometry({
      positions: new Float32Array(8),
      uvs: new Float32Array(8),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3])
    });
    this.mesh = new Mesh({ geometry: this.geometry, shader: this.shader });
    this.root.addChild(this.mesh);
  }

  /** Clear `target` and write one step into it. */
  run(renderer: Renderer, target: RenderTexture, input: DatamoshStepInput): void {
    const { region: r, bounds: b } = input;
    this.ensureQuad(r.width, r.height);

    const u = this.uniforms.uniforms;
    u.uRegion.set([r.x, r.y, r.width, r.height]);
    u.uLayer.set([b.cx, b.cy, b.w, b.h]);
    const gain = input.cur && input.prev ? input.residualGain : 0;
    u.uRot.set([b.cos, b.sin, input.strength, gain]);
    u.uGrid.set([input.motionCols, input.motionRows, MAX_MOTION_FRACTION, 0]);
    this.uniforms.update();

    const res = this.shader.resources;
    res.uMotion = input.motion.source;
    res.uFeedback = input.feedback.source;
    res.uCur = (gain > 0 ? input.cur! : Texture.EMPTY).source;
    res.uPrev = (gain > 0 ? input.prev! : Texture.EMPTY).source;

    renderer.render({ container: this.root, target, clear: true });

    const empty = Texture.EMPTY.source;
    res.uMotion = empty;
    res.uFeedback = empty;
    res.uCur = empty;
    res.uPrev = empty;
  }

  destroy(): void {
    this.root.destroy({ children: true });
    this.geometry.destroy();
    this.shader.destroy();
  }

  private ensureQuad(w: number, h: number): void {
    if (w === this.quadW && h === this.quadH) return;
    this.quadW = w;
    this.quadH = h;
    const quad = new Float32Array([0, 0, w, 0, w, h, 0, h]);
    this.geometry.positions = quad;
    this.geometry.uvs = quad.slice();
  }
}
