import { UniformGroup, type Renderer, type RenderTexture, type Texture } from 'pixi.js';
import { BLOCK_BLEED, BLOCK_CLEAN, BLOCK_OUTSIDE, BLOCK_PIXELATE, BLOCK_SMEAR, BLOCK_STALE, STATE_PARAM_ZERO } from '../blockPlan';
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
 * Glitched blocks next to recovered ones then pull toward the recovered frame
 * (RECOVERY_RING), and a chroma pass subsamples their colour (see below).
 *
 * Block indices and offsets use integer arithmetic: float division can land a
 * pixel on the wrong side of a block edge on some GPUs. Colours are
 * premultiplied and quantized to 8 bits on output.
 */

/**
 * Strongest pull toward the recovered frame, at the edge a glitched block
 * shares with a recovered one; it fades to none across one block.
 */
export const RECOVERY_RING = 0.6;
/** Chroma cells per macroblock side: chroma is stored at 1/4 of block resolution. */
export const CHROMA_CELLS = 4;

const KINDS = `
const KIND_CLEAN = ${BLOCK_CLEAN};
const KIND_STALE = ${BLOCK_STALE};
const KIND_BLEED = ${BLOCK_BLEED};
const KIND_PIXELATE = ${BLOCK_PIXELATE};
const KIND_SMEAR = ${BLOCK_SMEAR};
const KIND_OUTSIDE = ${BLOCK_OUTSIDE};
const PARAM_ZERO = ${STATE_PARAM_ZERO};
const CHROMA_CELLS = ${CHROMA_CELLS};
`;

const wgslKinds = KINDS.replace(/const (\w+) = (\d+);/g, 'const $1: i32 = $2;');
const glslKinds = KINDS.replace(/const (\w+) = (\d+);/g, 'const int $1 = $2;');

const wgslSource = /* wgsl */ `${REGION_PASS_WGSL}
${wgslKinds}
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
  let up = st.g % 8;
  let edges = st.g / 8;
  let param = st.b * 256 + st.a - PARAM_ZERO;
  let bo = origin + blk * blockPx;
  let bs = min(vec2<i32>(blockPx), extent - bo);

  var c: vec4<f32>;
  if (kind == KIND_CLEAN || kind == KIND_OUTSIDE) {
    return cleanAt(p);
  } else if (kind == KIND_SMEAR) {
    let top = bo.y - (up - 1) * blockPx;
    let len = f32(param);
    let rows = min(2.0, len);
    let sy = f32(top) + (f32(p.y - top) + 0.5) * rows / len;
    let qy = clamp(sy, f32(top) + 0.5, f32(top) + rows - 0.5);
    c = bilinearClamp(uFeedback, vec2<f32>(f32(p.x) + 0.5, qy) - u.uFrame.xy);
  } else if (kind == KIND_STALE) {
    c = feedbackAt(p + vec2<i32>(param, 0));
  } else if (kind == KIND_BLEED) {
    c = blendColor(feedbackAt(p), cleanAt(p + vec2<i32>(param, 0)));
  } else if (kind == KIND_PIXELATE) {
    // Nearest-neighbour cell of an n × n downsample, sampled at the cell centre.
    let cell = ((p - bo) * 2 + 1) * param / (bs * 2);
    let centre = vec2<f32>(bo) + (vec2<f32>(cell) + 0.5) * vec2<f32>(bs) / f32(param);
    c = bilinearClamp(uFeedback, centre - u.uFrame.xy);
  } else {
    c = feedbackAt(p);
  }

  // Recovery ring: pull toward the recovered frame near recovered neighbours.
  if (edges != 0) {
    let d = vec2<f32>(p - bo) + 0.5;
    let far = vec2<f32>(bs) - d;
    let b = f32(blockPx);
    var w = 0.0;
    if ((edges & 1) != 0) { w = max(w, 1.0 - d.x / b); }
    if ((edges & 2) != 0) { w = max(w, 1.0 - far.x / b); }
    if ((edges & 4) != 0) { w = max(w, 1.0 - d.y / b); }
    if ((edges & 8) != 0) { w = max(w, 1.0 - far.y / b); }
    c = mix(c, cleanAt(p), clamp(w, 0.0, 1.0) * ${RECOVERY_RING.toFixed(3)});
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
${glslKinds}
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
  int up = st.g % 8;
  int edges = st.g / 8;
  int param = st.b * 256 + st.a - PARAM_ZERO;
  ivec2 bo = origin + blk * blockPx;
  ivec2 bs = min(ivec2(blockPx), extent - bo);

  if (kind == KIND_CLEAN || kind == KIND_OUTSIDE) {
    finalColor = cleanAt(p);
    return;
  }
  vec4 c;
  if (kind == KIND_SMEAR) {
    int top = bo.y - (up - 1) * blockPx;
    float len = float(param);
    float rows = min(2.0, len);
    float sy = float(top) + (float(p.y - top) + 0.5) * rows / len;
    float qy = clamp(sy, float(top) + 0.5, float(top) + rows - 0.5);
    c = bilinearClamp(uFeedback, vec2(float(p.x) + 0.5, qy) - uFrame.xy);
  } else if (kind == KIND_STALE) {
    c = feedbackAt(p + ivec2(param, 0));
  } else if (kind == KIND_BLEED) {
    c = blendColor(feedbackAt(p), cleanAt(p + ivec2(param, 0)));
  } else if (kind == KIND_PIXELATE) {
    ivec2 cell = ((p - bo) * 2 + 1) * param / (bs * 2);
    vec2 centre = vec2(bo) + (vec2(cell) + 0.5) * vec2(bs) / float(param);
    c = bilinearClamp(uFeedback, centre - uFrame.xy);
  } else {
    c = feedbackAt(p);
  }

  if (edges != 0) {
    vec2 d = vec2(p - bo) + 0.5;
    vec2 far = vec2(bs) - d;
    float b = float(blockPx);
    float w = 0.0;
    if ((edges & 1) != 0) w = max(w, 1.0 - d.x / b);
    if ((edges & 2) != 0) w = max(w, 1.0 - far.x / b);
    if ((edges & 4) != 0) w = max(w, 1.0 - d.y / b);
    if ((edges & 8) != 0) w = max(w, 1.0 - far.y / b);
    c = mix(c, cleanAt(p), clamp(w, 0.0, 1.0) * ${RECOVERY_RING.toFixed(3)});
  }
  finalColor = quantize8(c);
}
`;

// ------------------------------------------------------------------ chroma

/*
 * Codec chroma: glitched blocks keep full-resolution luma but take chroma
 * from a grid of CHROMA_CELLS × CHROMA_CELLS cells per macroblock, averaged
 * and bilinearly upsampled, so colour bleeds across edges as in a starved
 * codec. True 4:2:0 (half-resolution) cells are 1–2 px at export sizes, too
 * small to read. Recovered blocks stay exact, so nothing pops on settle.
 *
 * YCbCr is BT.601 on premultiplied colour; chroma averages weight by alpha.
 * The chroma texture stores (Cb + 0.5, Cr + 0.5, mean alpha, 1) per cell.
 */

const CHROMA_WGSL_FNS = /* wgsl */ `
fn luma601(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.299, 0.587, 0.114));
}

fn chroma601(c: vec3<f32>) -> vec2<f32> {
  let y = luma601(c);
  return vec2<f32>((c.b - y) * 0.564, (c.r - y) * 0.713);
}
`;

const CHROMA_GLSL_FNS = /* glsl */ `
float luma601(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

vec2 chroma601(vec3 c) {
  float y = luma601(c);
  return vec2((c.b - y) * 0.564, (c.r - y) * 0.713);
}
`;

/** Largest chroma cell side the averaging loop covers (block sides up to 128 px). */
const MAX_CELL = 32;

const chromaWgsl = /* wgsl */ `${REGION_PASS_WGSL}
${CHROMA_WGSL_FNS}
struct ChromaUniforms {
  uBounds: vec4<f32>,
  uFrame: vec4<f32>,
};

@group(1) @binding(0) var<uniform> chromaUniforms: ChromaUniforms;
@group(2) @binding(0) var uLook: texture_2d<f32>;

@fragment
fn mainFragment(@location(0) vPos: vec2<f32>) -> @location(0) vec4<f32> {
  let u = chromaUniforms;
  let size = vec2<i32>(u.uBounds.zw) - vec2<i32>(u.uBounds.xy);
  let blockPx = i32(u.uFrame.z);
  let cell = vec2<i32>(floor(vPos));
  // Pixel x is in cell floor(x * CELLS / blockPx): [ceil(i·B/C), ceil((i+1)·B/C)).
  let lo = (cell * blockPx + ${CHROMA_CELLS - 1}) / ${CHROMA_CELLS};
  let hi = min(((cell + 1) * blockPx + ${CHROMA_CELLS - 1}) / ${CHROMA_CELLS}, size);
  var sum = vec3<f32>(0.0);
  var count = 0.0;
  for (var y = 0; y < ${MAX_CELL}; y++) {
    let py = lo.y + y;
    if (py >= hi.y) { break; }
    for (var x = 0; x < ${MAX_CELL}; x++) {
      let px = lo.x + x;
      if (px >= hi.x) { break; }
      let c = textureLoad(uLook, vec2<i32>(px, py), 0);
      sum += vec3<f32>(chroma601(c.rgb), c.a);
      count += 1.0;
    }
  }
  if (sum.z <= 0.0) {
    return vec4<f32>(0.5, 0.5, 0.0, 1.0);
  }
  return vec4<f32>(sum.xy / sum.z + 0.5, sum.z / count, 1.0);
}
`;

const chromaGlsl = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 vPos;
out vec4 finalColor;

uniform vec4 uBounds;
uniform vec4 uFrame;
uniform sampler2D uLook;
${CHROMA_GLSL_FNS}
void main(void) {
  ivec2 size = ivec2(uBounds.zw) - ivec2(uBounds.xy);
  int blockPx = int(uFrame.z);
  ivec2 cell = ivec2(floor(vPos));
  ivec2 lo = (cell * blockPx + ${CHROMA_CELLS - 1}) / ${CHROMA_CELLS};
  ivec2 hi = min(((cell + 1) * blockPx + ${CHROMA_CELLS - 1}) / ${CHROMA_CELLS}, size);
  vec3 sum = vec3(0.0);
  float count = 0.0;
  for (int y = 0; y < ${MAX_CELL}; y++) {
    int py = lo.y + y;
    if (py >= hi.y) break;
    for (int x = 0; x < ${MAX_CELL}; x++) {
      int px = lo.x + x;
      if (px >= hi.x) break;
      vec4 c = texelFetch(uLook, ivec2(px, py), 0);
      sum += vec3(chroma601(c.rgb), c.a);
      count += 1.0;
    }
  }
  finalColor = sum.z <= 0.0 ? vec4(0.5, 0.5, 0.0, 1.0) : vec4(sum.xy / sum.z + 0.5, sum.z / count, 1.0);
}
`;

const finalWgsl = /* wgsl */ `${REGION_PASS_WGSL}
${wgslKinds}
${CHROMA_WGSL_FNS}
struct FinalUniforms {
  uFrame: vec4<f32>,
};

@group(1) @binding(0) var<uniform> finalUniforms: FinalUniforms;
@group(1) @binding(1) var uState: texture_2d<f32>;
@group(2) @binding(0) var uLook: texture_2d<f32>;
@group(3) @binding(0) var uChroma: texture_2d<f32>;

@fragment
fn mainFragment(@location(0) vPos: vec2<f32>) -> @location(0) vec4<f32> {
  let blockPx = i32(finalUniforms.uFrame.z);
  let local = vec2<i32>(floor(vPos));
  let look = textureLoad(uLook, local, 0);
  let kind = i32(floor(textureLoad(uState, local / blockPx, 0).r * 255.0 + 0.5));
  if (kind == KIND_CLEAN || kind == KIND_OUTSIDE || look.a <= 0.0) {
    return look;
  }
  // Bilinear between chroma cell centres, weighted by each cell's coverage.
  let size = vec2<i32>(textureDimensions(uChroma));
  let q = (vec2<f32>(local) + 0.5) * f32(CHROMA_CELLS) / f32(blockPx) - 0.5;
  let i = floor(q);
  let f = q - i;
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k++) {
    let o = vec2<i32>(k % 2, k / 2);
    let t = textureLoad(uChroma, clamp(vec2<i32>(i) + o, vec2<i32>(0), size - 1), 0);
    let wxy = select(1.0 - f, f, vec2<bool>(o.x == 1, o.y == 1));
    let w = wxy.x * wxy.y * t.b;
    acc += vec3<f32>((t.rg - 0.5) * w, w);
  }
  if (acc.z <= 0.0) {
    return look;
  }
  let cbcr = acc.xy / acc.z;
  let y = luma601(look.rgb) / look.a;
  let rgb = vec3<f32>(y + 1.403 * cbcr.y, y - 0.344 * cbcr.x - 0.714 * cbcr.y, y + 1.773 * cbcr.x);
  return quantize8(vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)) * look.a, look.a));
}
`;

const finalGlsl = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

in vec2 vPos;
out vec4 finalColor;

uniform vec4 uFrame;
uniform sampler2D uState;
uniform sampler2D uLook;
uniform sampler2D uChroma;
${glslKinds}
${REGION_PASS_GLSL_HELPERS}
${CHROMA_GLSL_FNS}
void main(void) {
  int blockPx = int(uFrame.z);
  ivec2 local = ivec2(floor(vPos));
  vec4 look = texelFetch(uLook, local, 0);
  int kind = int(floor(texelFetch(uState, local / blockPx, 0).r * 255.0 + 0.5));
  if (kind == KIND_CLEAN || kind == KIND_OUTSIDE || look.a <= 0.0) {
    finalColor = look;
    return;
  }
  ivec2 size = textureSize(uChroma, 0);
  vec2 q = (vec2(local) + 0.5) * float(CHROMA_CELLS) / float(blockPx) - 0.5;
  vec2 i = floor(q);
  vec2 f = q - i;
  vec3 acc = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k % 2, k / 2);
    vec4 t = texelFetch(uChroma, clamp(ivec2(i) + o, ivec2(0), size - 1), 0);
    vec2 wxy = mix(1.0 - f, f, vec2(o));
    float w = wxy.x * wxy.y * t.b;
    acc += vec3((t.rg - 0.5) * w, w);
  }
  if (acc.z <= 0.0) {
    finalColor = look;
    return;
  }
  vec2 cbcr = acc.xy / acc.z;
  float y = luma601(look.rgb) / look.a;
  vec3 rgb = vec3(y + 1.403 * cbcr.y, y - 0.344 * cbcr.x - 0.714 * cbcr.y, y + 1.773 * cbcr.x);
  finalColor = quantize8(vec4(clamp(rgb, 0.0, 1.0) * look.a, look.a));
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
  /** Bounds-sized scratch for the block look before chroma subsampling. */
  look: RenderTexture;
  /** CHROMA_CELLS × the block grid. */
  chroma: RenderTexture;
}

/**
 * The composite passes shared by every layer of a renderer: the block look,
 * then its chroma grid, then luma plus upsampled chroma into `target`
 * (bounds-sized).
 */
export class GlitchComposite {
  // Uniform orders must match their WGSL structs.
  private readonly uniforms = new UniformGroup({
    uBounds: { value: new Float32Array(4), type: 'vec4<f32>' },
    uFrame: { value: new Float32Array(4), type: 'vec4<f32>' }
  });
  private readonly chromaUniforms = new UniformGroup({
    uBounds: { value: new Float32Array(4), type: 'vec4<f32>' },
    uFrame: { value: new Float32Array(4), type: 'vec4<f32>' }
  });
  private readonly finalUniforms = new UniformGroup({
    uFrame: { value: new Float32Array(4), type: 'vec4<f32>' }
  });
  private readonly lookPass = new RegionPass('glitch-composite', wgslSource, glslFragment, 'compositeUniforms', this.uniforms,
    ['uState', 'uFeedback', 'uClean']);
  private readonly chromaPass = new RegionPass('glitch-chroma', chromaWgsl, chromaGlsl, 'chromaUniforms', this.chromaUniforms,
    ['uLook']);
  private readonly finalPass = new RegionPass('glitch-final', finalWgsl, finalGlsl, 'finalUniforms', this.finalUniforms,
    ['uState', 'uLook', 'uChroma']);

  run(renderer: Renderer, target: RenderTexture, input: CompositeInput): void {
    const { bounds: b, region: r, blockPx } = input;
    const w = b.x1 - b.x0;
    const h = b.y1 - b.y0;
    this.uniforms.uniforms.uBounds.set([b.x0, b.y0, b.x1, b.y1]);
    this.uniforms.uniforms.uFrame.set([r.x, r.y, blockPx, 0]);
    this.uniforms.update();
    this.lookPass.run(renderer, input.look, w, h, { uState: input.state, uFeedback: input.feedback, uClean: input.clean });

    this.chromaUniforms.uniforms.uBounds.set([b.x0, b.y0, b.x1, b.y1]);
    this.chromaUniforms.uniforms.uFrame.set([r.x, r.y, blockPx, 0]);
    this.chromaUniforms.update();
    this.chromaPass.run(renderer, input.chroma, input.chroma.width, input.chroma.height, { uLook: input.look });

    this.finalUniforms.uniforms.uFrame.set([0, 0, blockPx, 0]);
    this.finalUniforms.update();
    this.finalPass.run(renderer, target, w, h, { uState: input.state, uLook: input.look, uChroma: input.chroma });
  }

  destroy(): void {
    this.lookPass.destroy();
    this.chromaPass.destroy();
    this.finalPass.destroy();
  }
}
