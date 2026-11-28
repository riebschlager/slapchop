import type { CanvasSize } from '../../lib/canvasSize';
import { getGifFrameAtTime } from '../../lib/gifUtils';
import {
  GlitchAsset,
  GlitchConfig,
  GlitchLayerSpec,
  GlitchRecoveryPattern,
  hashInt,
  resolveGlitchLayer
} from './model';
import { CorruptionOp, pickBlockCorruption } from './corruption';
import { getGifMotionField, GifMotionField } from './motionField';

const SIM_FPS = 30;
const MAX_ACTIVE_LAYERS = 14;
// Live preview never replays more than this many simulation steps in one
// frame; a stall or long frame skips simulated time instead of freezing the UI.
const MAX_LIVE_CATCHUP_STEPS = 15;
const MAX_POOLED_CANVASES = 4;

interface ActiveGlitchLayer {
  spec: GlitchLayerSpec;
  motionField: GifMotionField;
  feedbackCanvas: HTMLCanvasElement | null;
  /** GIF frame the feedback was last displaced by; motion applies once per frame change. */
  lastFrameIdx: number;
  settled: boolean;
}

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

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function blockRecoveryThreshold(
  pattern: GlitchRecoveryPattern,
  col: number,
  row: number,
  cols: number,
  rows: number,
  seed: number,
  motionMag: number
): number {
  const h = (hashInt(col, row, seed) & 0xffff) / 65535;
  if (pattern === 'scattered') {
    return 0.08 + h * 0.88;
  }
  if (pattern === 'sweep') {
    const u = cols > 1 ? col / (cols - 1) : 0;
    const v = rows > 1 ? row / (rows - 1) : 0;
    const dir = (hashInt(seed, 17, 3) & 3);
    const axis = dir === 0 ? u : dir === 1 ? 1 - u : dir === 2 ? v : 1 - v;
    return clamp01(axis * 0.72 + h * 0.28);
  }
  if (pattern === 'motion') {
    // High-motion blocks distort longer before snapping to the incoming GIF.
    return clamp01(0.1 + motionMag * 0.55 + h * 0.35);
  }
  // 'clustered': coarse 3x3 macro-clusters + fine block jitter for organic patches.
  const cCol = Math.floor(col / 3);
  const cRow = Math.floor(row / 3);
  const cluster = (hashInt(cCol, cRow, seed ^ 0x51f15) & 0xffff) / 65535;
  return clamp01(0.06 + cluster * 0.68 + h * 0.24);
}

function getFrameIndex(gifData: GlitchAsset['gifData'], localTimeSec: number): number {
  const frames = gifData.frames;
  if (frames.length <= 1 || gifData.totalDurationMs <= 0) return 0;
  const ms = ((localTimeSec * 1000) % gifData.totalDurationMs + gifData.totalDurationMs) % gifData.totalDurationMs;
  for (let i = 0; i < frames.length; i++) {
    if (ms < frames[i].endTimeMs) return i;
  }
  return frames.length - 1;
}

/**
 * Datamosh GIF collage compositor shared by PixiJS and Canvas 2D.
 *
 * The scene is a stateful simulation stepped at SIM_FPS on a simulation clock.
 * Export renderers (`live = false`) anchor that clock at timeline 0 and restart
 * on any config change or backward seek, so exported frames are a deterministic
 * function of (time, document state). The live preview (`live = true`) instead
 * starts its clock at the moment it (re)starts and applies config edits to the
 * running collage, because replaying an unbounded live timeline from 0 on every
 * slider tick would stall the UI.
 */
export class GlitchRenderer {
  private outputCanvas: HTMLCanvasElement | null = null;
  private bakedCanvas: HTMLCanvasElement | null = null;
  private scratchCanvas: HTMLCanvasElement | null = null;
  private layerTempCanvas: HTMLCanvasElement | null = null;
  /** Tiny scratch for collapsing a block to a few cells (pixelate artifact). */
  private cellCanvas: HTMLCanvasElement | null = null;
  private canvasPool: HTMLCanvasElement[] = [];

  private width = 0;
  private height = 0;
  private structureKey = '';
  private assetsRef: readonly GlitchAsset[] = [];

  /** Timeline seconds at which simulation time 0 sits. Always 0 for export. */
  private origin = 0;
  private currentStep = -1;
  private nextSpawnIndex = 0;
  private nextSpawnTime = 0;
  private activeLayers: ActiveGlitchLayer[] = [];

  constructor(private readonly live = false) {}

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
    this.resetSimulation(t);
  }

  private acquireCanvas(): HTMLCanvasElement {
    const pooled = this.canvasPool.pop();
    if (pooled) {
      pooled.getContext('2d')?.clearRect(0, 0, this.width, this.height);
      return pooled;
    }
    return createCanvas(this.width, this.height);
  }

  private releaseLayerCanvas(layer: ActiveGlitchLayer): void {
    const canvas = layer.feedbackCanvas;
    layer.feedbackCanvas = null;
    if (canvas && canvas.width === this.width && canvas.height === this.height
      && this.canvasPool.length < MAX_POOLED_CANVASES) {
      this.canvasPool.push(canvas);
    }
  }

  private resetSimulation(t: number): void {
    for (const layer of this.activeLayers) this.releaseLayerCanvas(layer);
    this.activeLayers = [];
    this.currentStep = -1;
    this.nextSpawnIndex = 0;
    this.nextSpawnTime = 0;
    this.origin = this.live ? t : 0;
    // The baked layer stays transparent; both renderers paint the background beneath it.
    this.bakedCanvas?.getContext('2d')?.clearRect(0, 0, this.width, this.height);
  }

  private layerBounds(spec: GlitchLayerSpec, design: CanvasSize): LayerBounds | null {
    const sx = this.width / design.width;
    const sy = this.height / design.height;
    const cx = (design.width / 2 + spec.x) * sx;
    const cy = (design.height / 2 + spec.y) * sy;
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

  private blockSizePx(config: GlitchConfig, design: CanvasSize): number {
    return Math.max(4, Math.round(config.blockSize * (this.width / design.width)));
  }

  private drawLayerFrame(
    ctx: CanvasRenderingContext2D,
    layer: GlitchLayerSpec,
    simT: number,
    config: GlitchConfig,
    design: CanvasSize
  ): boolean {
    const localTime = Math.max(0, simT - layer.spawnTime) * config.gifSpeed + layer.phaseOffset;
    const frame = getGifFrameAtTime(layer.asset.gifData, localTime, 1);
    if (!frame) return false;

    const sx = this.width / design.width;
    const sy = this.height / design.height;
    const cx = (design.width / 2 + layer.x) * sx;
    const cy = (design.height / 2 + layer.y) * sy;
    const w = layer.width * sx;
    const h = layer.height * sy;

    ctx.save();
    ctx.translate(cx, cy);
    if (layer.rotation !== 0) ctx.rotate(layer.rotation);
    ctx.drawImage(frame, -w / 2, -h / 2, w, h);
    ctx.restore();
    return true;
  }

  private compositeSceneInto(
    target: HTMLCanvasElement,
    simT: number,
    config: GlitchConfig,
    design: CanvasSize
  ): void {
    const ctx = target.getContext('2d');
    if (!ctx || !this.bakedCanvas) return;

    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(this.bakedCanvas, 0, 0);

    for (const layer of this.activeLayers) {
      if (layer.settled || !layer.feedbackCanvas) {
        this.drawLayerFrame(ctx, layer.spec, simT, config, design);
      } else {
        this.compositeGlitchingLayer(ctx, layer, simT, config, design);
      }
    }
  }

  private compositeGlitchingLayer(
    ctx: CanvasRenderingContext2D,
    layer: ActiveGlitchLayer,
    simT: number,
    config: GlitchConfig,
    design: CanvasSize
  ): void {
    if (!layer.feedbackCanvas || !this.layerTempCanvas) return;
    const tempCtx = this.layerTempCanvas.getContext('2d');
    if (!tempCtx) return;

    const spec = layer.spec;
    const b = this.layerBounds(spec, design);
    if (!b) return;
    const progress = clamp01((simT - spec.spawnTime) / Math.max(0.05, config.glitchDuration));
    const rw = b.x1 - b.x0;
    const rh = b.y1 - b.y0;

    // Render the incoming live GIF frame into layerTempCanvas in the same rect.
    tempCtx.clearRect(b.x0, b.y0, rw, rh);
    this.drawLayerFrame(tempCtx, spec, simT, config, design);

    const blockPx = this.blockSizePx(config, design);
    const cols = Math.max(1, Math.ceil(rw / blockPx));
    const rows = Math.max(1, Math.ceil(rh / blockPx));

    const mf = layer.motionField;
    const localTime = Math.max(0, simT - spec.spawnTime) * config.gifSpeed + spec.phaseOffset;
    const mfOffset = getFrameIndex(spec.asset.gifData, localTime) * mf.cols * mf.rows;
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
        const threshold = blockRecoveryThreshold(config.recoveryPattern, bc, br, cols, rows, spec.seed, mag);

        if (progress >= threshold) {
          // Corrected macroblock: show true incoming GIF frame.
          ctx.drawImage(this.layerTempCanvas, px, py, bw, bh, px, py, bw, bh);
          continue;
        }

        // Glitched macroblock: show motion-displaced frozen feedback.
        const op = pickBlockCorruption(bc, br, tick, spec.seed, config.corruption, mag, threshold - progress < 0.14);
        if (!op) {
          ctx.drawImage(layer.feedbackCanvas, px, py, bw, bh, px, py, bw, bh);
        } else if (op.kind === 'smear') {
          ctx.drawImage(layer.feedbackCanvas, px, py, bw, bh, px, py, bw, bh);
          smears.push(px, py, bw, Math.min(op.amount * blockPx, b.y1 - py));
        } else {
          this.drawCorruptBlock(ctx, op, layer.feedbackCanvas, b, px, py, bw, bh, blockPx);
        }
      }
    }

    // Streaks run down across later rows, so draw them after the block pass
    // rather than letting the next row overwrite them.
    for (let i = 0; i < smears.length; i += 4) {
      const [px, py, bw, len] = [smears[i], smears[i + 1], smears[i + 2], smears[i + 3]];
      ctx.drawImage(layer.feedbackCanvas, px, py, bw, Math.min(2, len), px, py, bw, len);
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

  private stepGlitchFeedback(
    layer: ActiveGlitchLayer,
    stepTime: number,
    config: GlitchConfig,
    design: CanvasSize
  ): void {
    if (!layer.feedbackCanvas || !this.scratchCanvas) return;
    const fbCtx = layer.feedbackCanvas.getContext('2d');
    const scCtx = this.scratchCanvas.getContext('2d');
    if (!fbCtx || !scCtx) return;

    const spec = layer.spec;
    const b = this.layerBounds(spec, design);
    if (!b) return;
    const rw = b.x1 - b.x0;
    const rh = b.y1 - b.y0;

    const mf = layer.motionField;
    const localTime = Math.max(0, stepTime - spec.spawnTime) * config.gifSpeed + spec.phaseOffset;
    const frameIdx = getFrameIndex(spec.asset.gifData, localTime);
    // Like a P-frame, each GIF frame's motion is applied once, not once per
    // simulation step, so held frames don't keep dragging the image.
    const displace = frameIdx !== layer.lastFrameIdx && config.motionDisplacement > 0;
    layer.lastFrameIdx = frameIdx;
    const decay = config.feedbackDecay > 0 && this.layerTempCanvas;
    if (!displace && !decay) return;

    // Only this layer's bounds change; copy them into scratch as the baseline.
    scCtx.clearRect(b.x0, b.y0, rw, rh);
    scCtx.drawImage(layer.feedbackCanvas, b.x0, b.y0, rw, rh, b.x0, b.y0, rw, rh);

    if (displace) {
      const blockPx = this.blockSizePx(config, design);
      const cols = Math.max(1, Math.ceil(rw / blockPx));
      const rows = Math.max(1, Math.ceil(rh / blockPx));
      const mfOffset = frameIdx * mf.cols * mf.rows;
      const strength = config.motionDisplacement * 1.4;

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
          scCtx.drawImage(layer.feedbackCanvas, srcX, srcY, bw, bh, px, py, bw, bh);
        }
      }
    }

    // Subtle feedback decay toward the incoming GIF if configured.
    if (decay && this.layerTempCanvas) {
      const tempCtx = this.layerTempCanvas.getContext('2d');
      if (tempCtx) {
        tempCtx.clearRect(b.x0, b.y0, rw, rh);
        this.drawLayerFrame(tempCtx, spec, stepTime, config, design);
        scCtx.save();
        scCtx.globalAlpha = config.feedbackDecay * 0.18;
        scCtx.drawImage(this.layerTempCanvas, b.x0, b.y0, rw, rh, b.x0, b.y0, rw, rh);
        scCtx.restore();
      }
    }

    fbCtx.clearRect(b.x0, b.y0, rw, rh);
    fbCtx.drawImage(this.scratchCanvas, b.x0, b.y0, rw, rh, b.x0, b.y0, rw, rh);
  }

  private advanceToStep(targetStep: number, assets: readonly GlitchAsset[], config: GlitchConfig, design: CanvasSize): void {
    for (let step = this.currentStep + 1; step <= targetStep; step++) {
      const stepTime = step / SIM_FPS;

      // Spawn on a running schedule rather than index * interval, so a live
      // edit to the interval changes the cadence without a burst or a gap.
      while (this.nextSpawnTime <= stepTime + 1e-6) {
        const idx = this.nextSpawnIndex;
        const spawnTime = this.nextSpawnTime;
        this.nextSpawnIndex += 1;
        this.nextSpawnTime += config.spawnInterval;
        const resolved = resolveGlitchLayer(assets, config, idx, design);
        if (!resolved) continue;
        const spec = { ...resolved, spawnTime };

        // Layer 0 starts settled so frame 0 has an immediate base GIF.
        const startsSettled = idx === 0;
        let feedbackCanvas: HTMLCanvasElement | null = null;
        if (!startsSettled) {
          feedbackCanvas = this.acquireCanvas();
          this.compositeSceneInto(feedbackCanvas, stepTime, config, design);
        }

        this.activeLayers.push({
          spec,
          motionField: getGifMotionField(spec.asset.gifData),
          feedbackCanvas,
          lastFrameIdx: getFrameIndex(spec.asset.gifData, spec.phaseOffset),
          settled: startsSettled
        });
      }

      // Advance active glitching layers and settle any that finished.
      for (const layer of this.activeLayers) {
        if (layer.settled) continue;
        if (stepTime >= layer.spec.spawnTime + config.glitchDuration) {
          layer.settled = true;
          this.releaseLayerCanvas(layer);
        } else {
          this.stepGlitchFeedback(layer, stepTime, config, design);
        }
      }

      // Bake oldest settled layers into bakedCanvas to keep memory & draw calls bounded.
      const bakedCtx = this.bakedCanvas?.getContext('2d');
      while (bakedCtx && this.activeLayers.length > MAX_ACTIVE_LAYERS && this.activeLayers[0].settled) {
        const oldest = this.activeLayers.shift()!;
        this.drawLayerFrame(bakedCtx, oldest.spec, stepTime, config, design);
      }

      this.currentStep = step;
    }
  }

  /** Live edits to the library keep the running collage, dropping only layers whose GIF was removed. */
  private retainLayersFor(assets: readonly GlitchAsset[]): void {
    const present = new Set(assets);
    this.activeLayers = this.activeLayers.filter(layer => {
      if (present.has(layer.spec.asset)) return true;
      this.releaseLayerCanvas(layer);
      return false;
    });
  }

  render(
    assets: readonly GlitchAsset[],
    config: GlitchConfig,
    t: number,
    width: number,
    height: number,
    design: CanvasSize
  ): HTMLCanvasElement {
    const clampedT = Math.max(0, t);
    this.ensureCanvases(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), clampedT);

    // Live preview hot-applies config; export restarts so its frames depend only on (t, state).
    const structureKey = this.live
      ? `${design.width}x${design.height}`
      : `${design.width}x${design.height}|${JSON.stringify(config)}`;
    if (structureKey !== this.structureKey) {
      this.structureKey = structureKey;
      this.resetSimulation(clampedT);
    }

    const assetsChanged =
      this.assetsRef.length !== assets.length ||
      assets.some((a, i) => a !== this.assetsRef[i]);
    if (assetsChanged) {
      const wasEmpty = this.assetsRef.length === 0;
      this.assetsRef = assets.slice();
      if (this.live && !wasEmpty && assets.length > 0) this.retainLayersFor(assets);
      else this.resetSimulation(clampedT);
    }

    if (assets.length > 0) {
      let targetStep = Math.floor((clampedT - this.origin) * SIM_FPS + 1e-6);
      if (targetStep < this.currentStep) {
        this.resetSimulation(clampedT);
        targetStep = Math.floor((clampedT - this.origin) * SIM_FPS + 1e-6);
      }
      if (this.live && targetStep - this.currentStep > MAX_LIVE_CATCHUP_STEPS) {
        const skipped = targetStep - this.currentStep - MAX_LIVE_CATCHUP_STEPS;
        this.origin += skipped / SIM_FPS;
        targetStep -= skipped;
      }
      this.advanceToStep(targetStep, assets, config, design);
    }

    const simT = Math.max(0, clampedT - this.origin);
    if (this.outputCanvas) this.compositeSceneInto(this.outputCanvas, simT, config, design);
    return this.outputCanvas!;
  }

  destroy(): void {
    this.resetSimulation(0);
    this.canvasPool = [];
    this.outputCanvas = null;
    this.bakedCanvas = null;
    this.scratchCanvas = null;
    this.layerTempCanvas = null;
    this.cellCanvas = null;
    this.width = 0;
    this.height = 0;
  }
}
