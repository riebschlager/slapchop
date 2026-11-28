import type { CanvasSize } from '../../lib/canvasSize';
import { getGifFrameAtTime } from '../../lib/gifUtils';
import type { GlitchAsset, GlitchConfig, GlitchLayerSpec } from './model';
import { blockRecoveryThreshold, RECOVERY_FRONTIER } from './blocks';
import { CorruptionOp, pickBlockCorruption } from './corruption';
import { getGifMotionField, GifMotionField, NO_MOTION, prewarmGlitchMotion } from './motionField';
import {
  getFrameIndex,
  GlitchTimeline,
  glitchProgress,
  layerLocalTime,
  SIM_FPS,
  TimelineHooks,
  TimelineLayer
} from './timeline';

const MAX_POOLED_CANVASES = 4;

/** Per glitching layer: the frozen scene being dragged around. */
interface CpuLayerResource {
  feedback: HTMLCanvasElement;
}

type CpuLayer = TimelineLayer<CpuLayerResource>;

/** Output-pixel geometry of a layer: its rotated quad and clamped axis-aligned bounds. */
interface LayerBounds {
  cx: number;
  cy: number;
  w: number;
  h: number;
  cos: number;
  sin: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Canvas 2D GIF Glitch renderer: the lite fallback, using whole-block copies
 * for displacement. Schedule and layer lifetime come from GlitchTimeline.
 */
export class CpuGlitchRenderer {
  private readonly timeline: GlitchTimeline<CpuLayerResource>;
  private readonly hooks: TimelineHooks<CpuLayerResource>;

  private outputCanvas: HTMLCanvasElement | null = null;
  private bakedCanvas: HTMLCanvasElement | null = null;
  private scratchCanvas: HTMLCanvasElement | null = null;
  private layerTempCanvas: HTMLCanvasElement | null = null;
  /** Tiny scratch for collapsing a block to a few cells (pixelate artifact). */
  private cellCanvas: HTMLCanvasElement | null = null;
  private canvasPool: HTMLCanvasElement[] = [];

  private width = 0;
  private height = 0;
  // Config and design for the frame being rendered; hooks run inside render().
  private config!: GlitchConfig;
  private design!: CanvasSize;

  constructor(live = false) {
    this.timeline = new GlitchTimeline<CpuLayerResource>(live);
    this.hooks = {
      reset: () => this.bakedCanvas?.getContext('2d')?.clearRect(0, 0, this.width, this.height),
      spawn: (_layer, stepTime) => {
        const feedback = this.acquireCanvas();
        this.compositeSceneInto(feedback, stepTime);
        return { feedback };
      },
      step: (layer, stepTime, frameIdx, frameChanged) => this.stepFeedback(layer, stepTime, frameIdx, frameChanged),
      release: layer => this.releaseCanvas(layer.resource?.feedback ?? null),
      bake: (layer, stepTime) => {
        const ctx = this.bakedCanvas?.getContext('2d');
        if (ctx) this.drawLayerFrame(ctx, layer.spec, stepTime);
      }
    };
  }

  render(
    assets: readonly GlitchAsset[],
    config: GlitchConfig,
    t: number,
    width: number,
    height: number,
    design: CanvasSize
  ): HTMLCanvasElement {
    this.config = config;
    this.design = design;
    this.ensureCanvases(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), t);
    prewarmGlitchMotion(assets);
    const simT = this.timeline.advance(t, assets, config, design, this.hooks);
    this.compositeSceneInto(this.outputCanvas!, simT);
    return this.outputCanvas!;
  }

  destroy(): void {
    this.timeline.reset(0, this.hooks);
    this.canvasPool = [];
    this.outputCanvas = null;
    this.bakedCanvas = null;
    this.scratchCanvas = null;
    this.layerTempCanvas = null;
    this.cellCanvas = null;
    this.width = 0;
    this.height = 0;
  }

  private ensureCanvases(width: number, height: number, t: number): void {
    if (this.width === width && this.height === height && this.outputCanvas) return;
    this.width = width;
    this.height = height;
    this.outputCanvas = createCanvas(width, height);
    this.bakedCanvas = createCanvas(width, height);
    this.scratchCanvas = createCanvas(width, height);
    this.layerTempCanvas = createCanvas(width, height);
    this.cellCanvas ??= createCanvas(8, 8);
    this.canvasPool = [];
    // Feedback images are in output pixels, so a resize restarts the collage.
    this.timeline.reset(t, this.hooks);
  }

  private acquireCanvas(): HTMLCanvasElement {
    const pooled = this.canvasPool.pop();
    if (pooled) {
      pooled.getContext('2d')?.clearRect(0, 0, this.width, this.height);
      return pooled;
    }
    return createCanvas(this.width, this.height);
  }

  private releaseCanvas(canvas: HTMLCanvasElement | null): void {
    if (canvas && canvas.width === this.width && canvas.height === this.height
      && this.canvasPool.length < MAX_POOLED_CANVASES) {
      this.canvasPool.push(canvas);
    }
  }

  private layerBounds(spec: GlitchLayerSpec): LayerBounds | null {
    const sx = this.width / this.design.width;
    const sy = this.height / this.design.height;
    const cx = (this.design.width / 2 + spec.x) * sx;
    const cy = (this.design.height / 2 + spec.y) * sy;
    const w = spec.width * sx;
    const h = spec.height * sy;
    const cos = Math.cos(spec.rotation);
    const sin = Math.sin(spec.rotation);
    const halfW = (Math.abs(w * cos) + Math.abs(h * sin)) / 2;
    const halfH = (Math.abs(w * sin) + Math.abs(h * cos)) / 2;
    const x0 = Math.max(0, Math.floor(cx - halfW));
    const y0 = Math.max(0, Math.floor(cy - halfH));
    const x1 = Math.min(this.width, Math.ceil(cx + halfW));
    const y1 = Math.min(this.height, Math.ceil(cy + halfH));
    if (x1 <= x0 || y1 <= y0) return null;
    return { cx, cy, w, h, cos, sin, x0, y0, x1, y1 };
  }

  /** Motion-field cell under an output pixel, or -1 when it falls outside the rotated GIF. */
  private motionCellAt(b: LayerBounds, mf: GifMotionField, px: number, py: number): number {
    const dx = px - b.cx;
    const dy = py - b.cy;
    const u = (dx * b.cos + dy * b.sin) / b.w + 0.5;
    const v = (-dx * b.sin + dy * b.cos) / b.h + 0.5;
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return -1;
    return Math.floor(v * mf.rows) * mf.cols + Math.floor(u * mf.cols);
  }

  private blockSizePx(): number {
    return Math.max(4, Math.round(this.config.blockSize * (this.width / this.design.width)));
  }

  private drawLayerFrame(ctx: CanvasRenderingContext2D, spec: GlitchLayerSpec, simT: number): boolean {
    const frame = getGifFrameAtTime(spec.asset.gifData, layerLocalTime(spec, simT, this.config), 1);
    if (!frame) return false;

    const sx = this.width / this.design.width;
    const sy = this.height / this.design.height;
    const cx = (this.design.width / 2 + spec.x) * sx;
    const cy = (this.design.height / 2 + spec.y) * sy;
    const w = spec.width * sx;
    const h = spec.height * sy;

    ctx.save();
    ctx.translate(cx, cy);
    if (spec.rotation !== 0) ctx.rotate(spec.rotation);
    ctx.drawImage(frame, -w / 2, -h / 2, w, h);
    ctx.restore();
    return true;
  }

  private compositeSceneInto(target: HTMLCanvasElement, simT: number): void {
    const ctx = target.getContext('2d');
    if (!ctx || !this.bakedCanvas) return;

    // The baked layer stays transparent; both renderers paint the background beneath it.
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(this.bakedCanvas, 0, 0);

    for (const layer of this.timeline.layers) {
      if (layer.settled || !layer.resource) {
        this.drawLayerFrame(ctx, layer.spec, simT);
      } else {
        this.compositeGlitchingLayer(ctx, layer, layer.resource, simT);
      }
    }
  }

  private compositeGlitchingLayer(
    ctx: CanvasRenderingContext2D,
    layer: CpuLayer,
    res: CpuLayerResource,
    simT: number
  ): void {
    const tempCtx = this.layerTempCanvas?.getContext('2d');
    if (!this.layerTempCanvas || !tempCtx) return;

    const spec = layer.spec;
    const b = this.layerBounds(spec);
    if (!b) return;
    const progress = glitchProgress(spec, simT, this.config);
    const rw = b.x1 - b.x0;
    const rh = b.y1 - b.y0;

    // Render the incoming live GIF frame into layerTempCanvas in the same rect.
    tempCtx.clearRect(b.x0, b.y0, rw, rh);
    this.drawLayerFrame(tempCtx, spec, simT);

    const blockPx = this.blockSizePx();
    const cols = Math.max(1, Math.ceil(rw / blockPx));
    const rows = Math.max(1, Math.ceil(rh / blockPx));

    // Pending analysis reads as no motion; the field is picked up as soon as it lands.
    const mf = getGifMotionField(spec.asset.gifData) ?? NO_MOTION;
    const mfOffset = getFrameIndex(spec.asset.gifData, layerLocalTime(spec, simT, this.config)) * mf.cols * mf.rows;
    const tick = Math.floor(simT * SIM_FPS);
    // Flat [x, y, width, length] streak records, drawn after the block pass.
    const smears: number[] = [];

    for (let br = 0; br < rows; br++) {
      const py = b.y0 + br * blockPx;
      const bh = Math.min(blockPx, b.y1 - py);

      for (let bc = 0; bc < cols; bc++) {
        const px = b.x0 + bc * blockPx;
        const bw = Math.min(blockPx, b.x1 - px);
        const cell = this.motionCellAt(b, mf, px + bw / 2, py + bh / 2);

        // Blocks centred outside the rotated GIF only carry its anti-aliased
        // edge; show them clean so nothing pops in when the layer settles.
        if (cell < 0) {
          ctx.drawImage(this.layerTempCanvas, px, py, bw, bh, px, py, bw, bh);
          continue;
        }

        const mag = mf.magnitudes[mfOffset + cell] ?? 0;
        const threshold = blockRecoveryThreshold(this.config.recoveryPattern, bc, br, cols, rows, spec.seed, mag);

        if (progress >= threshold) {
          // Corrected macroblock: show true incoming GIF frame.
          ctx.drawImage(this.layerTempCanvas, px, py, bw, bh, px, py, bw, bh);
          continue;
        }

        // Glitched macroblock: show motion-displaced frozen feedback.
        const op = pickBlockCorruption(bc, br, tick, spec.seed, this.config.corruption, mag, threshold - progress < RECOVERY_FRONTIER);
        if (!op) {
          ctx.drawImage(res.feedback, px, py, bw, bh, px, py, bw, bh);
        } else if (op.kind === 'smear') {
          ctx.drawImage(res.feedback, px, py, bw, bh, px, py, bw, bh);
          smears.push(px, py, bw, Math.min(op.amount * blockPx, b.y1 - py));
        } else {
          this.drawCorruptBlock(ctx, op, res.feedback, b, px, py, bw, bh, blockPx);
        }
      }
    }

    // Streaks run down across later rows, so draw them after the block pass
    // rather than letting the next row overwrite them.
    for (let i = 0; i < smears.length; i += 4) {
      const [px, py, bw, len] = [smears[i], smears[i + 1], smears[i + 2], smears[i + 3]];
      ctx.drawImage(res.feedback, px, py, bw, Math.min(2, len), px, py, bw, len);
    }
  }

  private drawCorruptBlock(
    ctx: CanvasRenderingContext2D,
    op: CorruptionOp,
    feedback: HTMLCanvasElement,
    b: LayerBounds,
    px: number,
    py: number,
    bw: number,
    bh: number,
    blockPx: number
  ): void {
    if (op.kind === 'stale') {
      const sx = Math.max(b.x0, Math.min(b.x1 - bw, px + op.amount * blockPx));
      ctx.drawImage(feedback, sx, py, bw, bh, px, py, bw, bh);
      return;
    }
    if (op.kind === 'bleed' && this.layerTempCanvas) {
      ctx.drawImage(feedback, px, py, bw, bh, px, py, bw, bh);
      const sx = Math.max(0, Math.min(this.width - bw, px + Math.round(op.amount * blockPx / 8)));
      ctx.save();
      ctx.globalCompositeOperation = 'color';
      ctx.drawImage(this.layerTempCanvas, sx, py, bw, bh, px, py, bw, bh);
      ctx.restore();
      return;
    }
    if (op.kind === 'pixelate' && this.cellCanvas) {
      const cellCtx = this.cellCanvas.getContext('2d');
      if (cellCtx) {
        const n = op.amount;
        cellCtx.clearRect(0, 0, n, n);
        cellCtx.drawImage(feedback, px, py, bw, bh, 0, 0, n, n);
        const smoothing = ctx.imageSmoothingEnabled;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.cellCanvas, 0, 0, n, n, px, py, bw, bh);
        ctx.imageSmoothingEnabled = smoothing;
        return;
      }
    }
    ctx.drawImage(feedback, px, py, bw, bh, px, py, bw, bh);
  }

  private stepFeedback(layer: CpuLayer, stepTime: number, frameIdx: number, frameChanged: boolean): void {
    const res = layer.resource;
    if (!res || !this.scratchCanvas) return;
    const fbCtx = res.feedback.getContext('2d');
    const scCtx = this.scratchCanvas.getContext('2d');
    if (!fbCtx || !scCtx) return;

    const spec = layer.spec;
    const b = this.layerBounds(spec);
    if (!b) return;
    const rw = b.x1 - b.x0;
    const rh = b.y1 - b.y0;

    const displace = frameChanged && this.config.motionDisplacement > 0;
    const decay = this.config.feedbackDecay > 0;
    if (!displace && !decay) return;

    // Only this layer's bounds change; copy them into scratch as the baseline.
    scCtx.clearRect(b.x0, b.y0, rw, rh);
    scCtx.drawImage(res.feedback, b.x0, b.y0, rw, rh, b.x0, b.y0, rw, rh);

    if (displace) {
      const mf = getGifMotionField(spec.asset.gifData) ?? NO_MOTION;
      const blockPx = this.blockSizePx();
      const cols = Math.max(1, Math.ceil(rw / blockPx));
      const rows = Math.max(1, Math.ceil(rh / blockPx));
      const mfOffset = frameIdx * mf.cols * mf.rows;
      const strength = this.config.motionDisplacement * 1.4;

      for (let br = 0; br < rows; br++) {
        const py = b.y0 + br * blockPx;
        const bh = Math.min(blockPx, b.y1 - py);

        for (let bc = 0; bc < cols; bc++) {
          const px = b.x0 + bc * blockPx;
          const bw = Math.min(blockPx, b.x1 - px);
          const cell = this.motionCellAt(b, mf, px + bw / 2, py + bh / 2);
          if (cell < 0) continue;

          const vIdx = (mfOffset + cell) * 2;
          // Vectors are fractions of the GIF's size; scale to layer pixels,
          // then rotate into output space with the layer.
          const lx = (mf.vectors[vIdx] ?? 0) * b.w;
          const ly = (mf.vectors[vIdx + 1] ?? 0) * b.h;
          if (lx === 0 && ly === 0) continue;
          const dx = Math.round((lx * b.cos - ly * b.sin) * strength);
          const dy = Math.round((lx * b.sin + ly * b.cos) * strength);
          if (dx === 0 && dy === 0) continue;

          const srcX = Math.max(0, Math.min(this.width - bw, px - dx));
          const srcY = Math.max(0, Math.min(this.height - bh, py - dy));
          scCtx.clearRect(px, py, bw, bh);
          scCtx.drawImage(res.feedback, srcX, srcY, bw, bh, px, py, bw, bh);
        }
      }
    }

    // Subtle feedback decay toward the incoming GIF if configured.
    const tempCtx = this.layerTempCanvas?.getContext('2d');
    if (decay && this.layerTempCanvas && tempCtx) {
      tempCtx.clearRect(b.x0, b.y0, rw, rh);
      this.drawLayerFrame(tempCtx, spec, stepTime);
      scCtx.save();
      scCtx.globalAlpha = this.config.feedbackDecay * 0.18;
      scCtx.drawImage(this.layerTempCanvas, b.x0, b.y0, rw, rh, b.x0, b.y0, rw, rh);
      scCtx.restore();
    }

    fbCtx.clearRect(b.x0, b.y0, rw, rh);
    fbCtx.drawImage(this.scratchCanvas, b.x0, b.y0, rw, rh, b.x0, b.y0, rw, rh);
  }
}
