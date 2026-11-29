import { Texture, UniformGroup, type Renderer, type RenderTexture } from 'pixi.js';
import type { LayerBounds, PixelRect } from '../layout';
import { MAX_MOTION_FRACTION } from '../layout';
import { MOTION_ZERO } from '../motionPacking';
import { REGION_PASS_GLSL_HELPERS, REGION_PASS_WGSL, RegionPass } from './regionPass';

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

const wgslSource = /* wgsl */ `${REGION_PASS_WGSL}
struct DatamoshUniforms {
  uRegion: vec4<f32>,
  uLayer: vec4<f32>,
  uRot: vec4<f32>,
  uGrid: vec4<f32>,
};

@group(1) @binding(0) var<uniform> datamoshUniforms: DatamoshUniforms;
@group(1) @binding(1) var uMotion: texture_2d<f32>;
@group(2) @binding(0) var uFeedback: texture_2d<f32>;
@group(3) @binding(0) var uCur: texture_2d<f32>;
@group(3) @binding(1) var uPrev: texture_2d<f32>;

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

// Bilinear read at a UV, transparent outside the texture.
fn bilinearClear(tex: texture_2d<f32>, uv: vec2<f32>) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(tex));
  let g = uv * vec2<f32>(size) - 0.5;
  let i = floor(g);
  let f = g - i;
  let i0 = vec2<i32>(i);
  let a = texelOrClear(tex, i0);
  let b = texelOrClear(tex, i0 + vec2<i32>(1, 0));
  let c = texelOrClear(tex, i0 + vec2<i32>(0, 1));
  let d = texelOrClear(tex, i0 + vec2<i32>(1, 1));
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
  return quantize8(vec4<f32>(min(color.rgb, vec3<f32>(color.a)), color.a));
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
${REGION_PASS_GLSL_HELPERS}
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

vec4 bilinearClear(sampler2D tex, vec2 uv) {
  ivec2 size = textureSize(tex, 0);
  vec2 g = uv * vec2(size) - 0.5;
  vec2 i = floor(g);
  vec2 f = g - i;
  ivec2 i0 = ivec2(i);
  vec4 a = texelOrClear(tex, i0);
  vec4 b = texelOrClear(tex, i0 + ivec2(1, 0));
  vec4 c = texelOrClear(tex, i0 + ivec2(0, 1));
  vec4 d = texelOrClear(tex, i0 + ivec2(1, 1));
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
  finalColor = quantize8(color);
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

/** One reusable step pass, shared by every layer of a renderer. */
export class DatamoshStep {
  // Order must match the WGSL DatamoshUniforms struct.
  private readonly uniforms = new UniformGroup({
    uRegion: { value: new Float32Array(4), type: 'vec4<f32>' },
    uLayer: { value: new Float32Array(4), type: 'vec4<f32>' },
    uRot: { value: new Float32Array(4), type: 'vec4<f32>' },
    uGrid: { value: new Float32Array(4), type: 'vec4<f32>' }
  });
  private readonly pass = new RegionPass('glitch-datamosh-step', wgslSource, glslFragment, 'datamoshUniforms', this.uniforms,
    ['uMotion', 'uFeedback', 'uCur', 'uPrev']);

  /** Clear `target` and write one step into it. */
  run(renderer: Renderer, target: RenderTexture, input: DatamoshStepInput): void {
    const { region: r, bounds: b } = input;
    const gain = input.cur && input.prev ? input.residualGain : 0;
    const u = this.uniforms.uniforms;
    u.uRegion.set([r.x, r.y, r.width, r.height]);
    u.uLayer.set([b.cx, b.cy, b.w, b.h]);
    u.uRot.set([b.cos, b.sin, input.strength, gain]);
    u.uGrid.set([input.motionCols, input.motionRows, MAX_MOTION_FRACTION, 0]);
    this.uniforms.update();
    this.pass.run(renderer, target, r.width, r.height, {
      uMotion: input.motion,
      uFeedback: input.feedback,
      uCur: gain > 0 ? input.cur! : Texture.EMPTY,
      uPrev: gain > 0 ? input.prev! : Texture.EMPTY
    });
  }

  destroy(): void {
    this.pass.destroy();
  }
}
