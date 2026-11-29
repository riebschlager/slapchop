import { UniformGroup, type Renderer, type RenderTexture, type Texture } from 'pixi.js';
import { BLOCK_BLEED, BLOCK_CLEAN, BLOCK_PIXELATE, BLOCK_SMEAR, BLOCK_STALE, STATE_PARAM_ZERO } from '../blockPlan';
import type { LayerBounds, PixelRect } from '../layout';
import { REGION_PASS_GLSL_HELPERS, REGION_PASS_WGSL, RegionPass } from './regionPass';

/**
 * Block composite of a glitching layer over its bounds. Every decision comes
 * from the block-state texture (`packBlockStates`), so the macroblock pattern
 * is the CPU renderer's. This shader decides only how each block looks:
 *
 * - clean: the incoming frame (recovered, or centred off the GIF);
 * - feedback: the datamoshed frozen scene;
 * - stale: feedback from a block to the side;
 * - bleed: the incoming frame's hue and saturation over feedback luminosity,
 *   misregistered (Canvas 2D's `color` blend, as the CPU renderer draws it);
 * - pixelate: feedback sampled once per flat cell;
 * - smear: the top rows of the streak's first block stretched down the column.
 *
 * Block indices and offsets use integer arithmetic: float division can land a
 * pixel on the wrong side of a block edge on some GPUs. Colours are
 * premultiplied and quantized to 8 bits on output.
 */

const KINDS = `
const KIND_CLEAN = ${BLOCK_CLEAN};
const KIND_STALE = ${BLOCK_STALE};
const KIND_BLEED = ${BLOCK_BLEED};
const KIND_PIXELATE = ${BLOCK_PIXELATE};
const KIND_SMEAR = ${BLOCK_SMEAR};
const PARAM_ZERO = ${STATE_PARAM_ZERO};
`;

const wgslSource = /* wgsl */ `${REGION_PASS_WGSL}
${KINDS.replace(/const (\w+) = (\d+);/g, 'const $1: i32 = $2;')}
struct CompositeUniforms {
  uBounds: vec4<f32>,
  uFrame: vec4<f32>,
};

@group(1) @binding(0) var<uniform> compositeUniforms: CompositeUniforms;
@group(1) @binding(1) var uState: texture_2d<f32>;
@group(2) @binding(0) var uFeedback: texture_2d<f32>;
@group(3) @binding(0) var uClean: texture_2d<f32>;

// Feedback at an output pixel; the region always covers the bounds.
fn feedbackAt(p: vec2<i32>) -> vec4<f32> {
  let size = vec2<i32>(textureDimensions(uFeedback));
  let q = clamp(p - vec2<i32>(compositeUniforms.uFrame.xy), vec2<i32>(0), size - 1);
  return textureLoad(uFeedback, q, 0);
}

// The incoming frame at an output pixel; transparent outside the bounds.
fn cleanAt(p: vec2<i32>) -> vec4<f32> {
  return texelOrClear(uClean, p - vec2<i32>(compositeUniforms.uBounds.xy));
}

fn lum(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.3, 0.59, 0.11));
}

fn clipColor(c: vec3<f32>) -> vec3<f32> {
  let l = lum(c);
  let n = min(min(c.r, c.g), c.b);
  let x = max(max(c.r, c.g), c.b);
  var o = c;
  if (n < 0.0) {
    o = l + (o - l) * l / max(l - n, 1e-6);
  }
  if (x > 1.0) {
    o = l + (o - l) * (1.0 - l) / max(x - l, 1e-6);
  }
  return o;
}

// Source-over with the non-separable 'color' blend, on premultiplied colours.
fn blendColor(b: vec4<f32>, s: vec4<f32>) -> vec4<f32> {
  if (s.a <= 0.0) {
    return b;
  }
  let cs = s.rgb / s.a;
  var cb = vec3<f32>(0.0);
  if (b.a > 0.0) {
    cb = b.rgb / b.a;
  }
  let mixed = clipColor(cs + (lum(cb) - lum(cs)));
  let cr = (1.0 - b.a) * cs + b.a * mixed;
  return vec4<f32>(s.a * cr + (1.0 - s.a) * b.rgb, s.a + b.a * (1.0 - s.a));
}

@fragment
fn mainFragment(@location(0) vPos: vec2<f32>) -> @location(0) vec4<f32> {
  let u = compositeUniforms;
  let origin = vec2<i32>(u.uBounds.xy);
  let extent = vec2<i32>(u.uBounds.zw);
  let blockPx = i32(u.uFrame.z);
  let local = vec2<i32>(floor(vPos));
  let p = origin + local;
  let blk = local / blockPx;
  let st = vec4<i32>(floor(textureLoad(uState, blk, 0) * 255.0 + 0.5));
  let kind = st.r;
  let param = st.b * 256 + st.a - PARAM_ZERO;
  let bo = origin + blk * blockPx;
  let bs = min(vec2<i32>(blockPx), extent - bo);

  var c: vec4<f32>;
  if (kind == KIND_CLEAN) {
    c = cleanAt(p);
  } else if (kind == KIND_STALE) {
    c = feedbackAt(p + vec2<i32>(param, 0));
  } else if (kind == KIND_BLEED) {
    c = blendColor(feedbackAt(p), cleanAt(p + vec2<i32>(param, 0)));
  } else if (kind == KIND_PIXELATE) {
    // Nearest-neighbour cell of an n × n downsample, sampled at the cell centre.
    let cell = ((p - bo) * 2 + 1) * param / (bs * 2);
    let centre = vec2<f32>(bo) + (vec2<f32>(cell) + 0.5) * vec2<f32>(bs) / f32(param);
    c = bilinearClamp(uFeedback, centre - u.uFrame.xy);
  } else if (kind == KIND_SMEAR) {
    let top = bo.y - (st.g - 1) * blockPx;
    let len = f32(param);
    let rows = min(2.0, len);
    let sy = f32(top) + (f32(p.y - top) + 0.5) * rows / len;
    let qy = clamp(sy, f32(top) + 0.5, f32(top) + rows - 0.5);
    c = bilinearClamp(uFeedback, vec2<f32>(f32(p.x) + 0.5, qy) - u.uFrame.xy);
  } else {
    c = feedbackAt(p);
  }
  return quantize8(c);
}
`;

const glslFragment = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 vPos;
out vec4 finalColor;

uniform vec4 uBounds;
uniform vec4 uFrame;
uniform sampler2D uState;
uniform sampler2D uFeedback;
uniform sampler2D uClean;
${KINDS.replace(/const (\w+) = (\d+);/g, 'const int $1 = $2;')}
${REGION_PASS_GLSL_HELPERS}
vec4 feedbackAt(ivec2 p) {
  ivec2 size = textureSize(uFeedback, 0);
  return texelFetch(uFeedback, clamp(p - ivec2(uFrame.xy), ivec2(0), size - 1), 0);
}

vec4 cleanAt(ivec2 p) {
  return texelOrClear(uClean, p - ivec2(uBounds.xy));
}

float lum(vec3 c) {
  return dot(c, vec3(0.3, 0.59, 0.11));
}

vec3 clipColor(vec3 c) {
  float l = lum(c);
  float n = min(min(c.r, c.g), c.b);
  float x = max(max(c.r, c.g), c.b);
  vec3 o = c;
  if (n < 0.0) o = l + (o - l) * l / max(l - n, 1e-6);
  if (x > 1.0) o = l + (o - l) * (1.0 - l) / max(x - l, 1e-6);
  return o;
}

vec4 blendColor(vec4 b, vec4 s) {
  if (s.a <= 0.0) return b;
  vec3 cs = s.rgb / s.a;
  vec3 cb = b.a > 0.0 ? b.rgb / b.a : vec3(0.0);
  vec3 mixed = clipColor(cs + (lum(cb) - lum(cs)));
  vec3 cr = (1.0 - b.a) * cs + b.a * mixed;
  return vec4(s.a * cr + (1.0 - s.a) * b.rgb, s.a + b.a * (1.0 - s.a));
}

void main(void) {
  ivec2 origin = ivec2(uBounds.xy);
  ivec2 extent = ivec2(uBounds.zw);
  int blockPx = int(uFrame.z);
  ivec2 local = ivec2(floor(vPos));
  ivec2 p = origin + local;
  ivec2 blk = local / blockPx;
  ivec4 st = ivec4(floor(texelFetch(uState, blk, 0) * 255.0 + 0.5));
  int kind = st.r;
  int param = st.b * 256 + st.a - PARAM_ZERO;
  ivec2 bo = origin + blk * blockPx;
  ivec2 bs = min(ivec2(blockPx), extent - bo);

  vec4 c;
  if (kind == KIND_CLEAN) {
    c = cleanAt(p);
  } else if (kind == KIND_STALE) {
    c = feedbackAt(p + ivec2(param, 0));
  } else if (kind == KIND_BLEED) {
    c = blendColor(feedbackAt(p), cleanAt(p + ivec2(param, 0)));
  } else if (kind == KIND_PIXELATE) {
    ivec2 cell = ((p - bo) * 2 + 1) * param / (bs * 2);
    vec2 centre = vec2(bo) + (vec2(cell) + 0.5) * vec2(bs) / float(param);
    c = bilinearClamp(uFeedback, centre - uFrame.xy);
  } else if (kind == KIND_SMEAR) {
    int top = bo.y - (st.g - 1) * blockPx;
    float len = float(param);
    float rows = min(2.0, len);
    float sy = float(top) + (float(p.y - top) + 0.5) * rows / len;
    float qy = clamp(sy, float(top) + 0.5, float(top) + rows - 0.5);
    c = bilinearClamp(uFeedback, vec2(float(p.x) + 0.5, qy) - uFrame.xy);
  } else {
    c = feedbackAt(p);
  }
  finalColor = quantize8(c);
}
`;

export interface CompositeInput {
  bounds: LayerBounds;
  /** Output-pixel rect `feedback` covers. */
  region: PixelRect;
  blockPx: number;
  /** Packed block states (`packBlockStates`), one texel per block. */
  state: Texture;
  feedback: RenderTexture;
  /** The incoming frame over the bounds. */
  clean: RenderTexture;
}

/** One reusable composite pass, shared by every layer of a renderer. Targets are bounds-sized. */
export class GlitchComposite {
  // Order must match the WGSL CompositeUniforms struct.
  private readonly uniforms = new UniformGroup({
    uBounds: { value: new Float32Array(4), type: 'vec4<f32>' },
    uFrame: { value: new Float32Array(4), type: 'vec4<f32>' }
  });
  private readonly pass = new RegionPass('glitch-composite', wgslSource, glslFragment, 'compositeUniforms', this.uniforms,
    ['uState', 'uFeedback', 'uClean']);

  run(renderer: Renderer, target: RenderTexture, input: CompositeInput): void {
    const { bounds: b, region: r } = input;
    this.uniforms.uniforms.uBounds.set([b.x0, b.y0, b.x1, b.y1]);
    this.uniforms.uniforms.uFrame.set([r.x, r.y, input.blockPx, 0]);
    this.uniforms.update();
    this.pass.run(renderer, target, b.x1 - b.x0, b.y1 - b.y0, {
      uState: input.state,
      uFeedback: input.feedback,
      uClean: input.clean
    });
  }

  destroy(): void {
    this.pass.destroy();
  }
}
