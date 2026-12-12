import type { CanvasSize } from '../../lib/canvasSize';
import { cellSideFor, mandalaRotation, resolveWedgeGeometry, wedgeCopies } from './geometry';
import type { KaleidoAsset, KaleidoConfig } from './model';
import { resolveKaleidoStep } from './plan';
import { KaleidoSession, MAX_CHECKPOINTS, type KaleidoSessionHooks } from './timeline';

function makeCell(side: number, live: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  // Keep offline feedback on a stable raster path across repeated readbacks
  // and checkpoint copies. Accelerated canvas can change rounding mid-replay.
  if (!live) canvas.getContext('2d', { willReadFrequently: true });
  return canvas;
}

/** One checkpoint: a copy of the cell plus the step it was taken after. */
interface CellCheckpoint {
  step: number;
  canvas: HTMLCanvasElement;
}

/**
 * Canvas 2D feedback kaleidoscope — the lesser fallback (same shared
 * semantics, different fidelity as GIF Glitch; see
 * docs/architecture/kaleido-feedback.md). It executes the identical plan and
 * session as the GPU renderer. Pass 1 builds the unit wedge — the previous
 * field through the step's transform with `globalAlpha` as the trail, then the
 * Slice stamps, all clipped to the wedge — and tiles it into a fresh field with
 * `wedgeCopies`, the inverse of the GPU's per-pixel fold, so the mirrored
 * copies feed back into each other. Hybrid draws whole stamps into that
 * field after tiling and before swapping. Pass 2 shows the field
 * rotated by the spin. Trail tint and desaturation are approximated (or
 * skipped where `ctx.filter` is unavailable), 8-bit blending bands faster and
 * leaves a faint residue the GPU's dithered or float field does not, and the
 * clipped copies can show faint seams the per-pixel fold avoids.
 */
export class Kaleido2dRenderer {
  private readonly session: KaleidoSession;

  private cell = 0;
  private cellRead: HTMLCanvasElement | null = null;
  private cellWrite: HTMLCanvasElement | null = null;
  /** The unit wedge of the step being built, before it is tiled. */
  private wedge: HTMLCanvasElement | null = null;
  private checkpoints: CellCheckpoint[] = [];

  /** Reused per render call; each caller gets this canvas back. */
  private readonly output: HTMLCanvasElement;

  private width = 0;
  private height = 0;
  private frameInputs: { config: KaleidoConfig; assets: readonly KaleidoAsset[] } = { config: null!, assets: [] };
  private frameDesign: CanvasSize = { width: 1080, height: 1920 };

  constructor(private readonly live: boolean) {
    this.output = makeCell(1, live);
    this.session = new KaleidoSession(live);
  }

  render(
    assets: readonly KaleidoAsset[],
    config: KaleidoConfig,
    t: number,
    width: number,
    height: number,
    design: CanvasSize
  ): HTMLCanvasElement {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const side = cellSideFor(config, w, h, design);
    if (side !== this.cell || this.width !== w || this.height !== h) {
      this.ensureSurfaces(side, w, h);
      this.session.reset(Math.max(0, t), this.hooks());
    }
    if (assets !== this.frameInputs.assets) this.session.reset(t, this.hooks());
    this.frameInputs = { config, assets };
    this.frameDesign = design;
    const simT = this.session.advance(t, config, design, this.hooks());
    return this.compose(config, simT, w, h);
  }

  destroy(): void {
    this.session.reset(0, this.hooks());
    this.releaseSurfaces();
    this.output.width = 0;
    this.output.height = 0;
  }

  // ------------------------------------------------------------- lifecycle

  private hooks(): KaleidoSessionHooks {
    return {
      reset: () => {
        this.clearCell();
        this.checkpoints = [];
      },
      restoreCheckpoint: targetStep => {
        const candidate = [...this.checkpoints].reverse().find(cp => cp.step <= targetStep);
        if (!candidate || !this.cellRead) return -1;
        const ctx = this.cellRead.getContext('2d');
        if (!ctx) return -1;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(candidate.canvas, 0, 0);
        return candidate.step;
      },
      step: step => this.stepCell(step),
      checkpoint: step => this.storeCheckpoint(step)
    };
  }

  private ensureSurfaces(side: number, width: number, height: number): void {
    this.releaseSurfaces();
    this.cell = side;
    this.width = width;
    this.height = height;
    this.cellRead = makeCell(side, this.live);
    this.cellWrite = makeCell(side, this.live);
    this.wedge = makeCell(side, this.live);
    this.output.width = width;
    this.output.height = height;
    this.clearCell();
  }

  private releaseSurfaces(): void {
    this.cellRead = null;
    this.cellWrite = null;
    this.wedge = null;
    this.checkpoints = [];
    this.cell = 0;
  }

  private clearCell(): void {
    for (const cell of [this.cellRead, this.cellWrite]) {
      const ctx = cell?.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, this.cell, this.cell);
    }
  }

  // ------------------------------------------------------------------ pass 1

  /** Composite one step: build the unit wedge, then tile it into the next field. */
  private stepCell(step: number): void {
    if (!this.cellRead || !this.cellWrite || !this.wedge) return;
    const { config, assets } = this.frameInputs;
    const ctx = this.wedge.getContext('2d');
    const out = this.cellWrite.getContext('2d');
    if (!ctx || !out) return;
    const plan = resolveKaleidoStep(config, assets, step);
    const geometry = resolveWedgeGeometry(config);
    const c = this.cell / 2;
    const px = this.width / this.frameDesign.width;
    const py = this.height / this.frameDesign.height;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.cell, this.cell);
    ctx.save();
    // No angular bleed: neighbouring copies share each edge exactly, and the
    // additive tiling below sums their complementary anti-aliased coverage
    // back to one layer. Any overlap would be fed back every step and grow
    // into bright spokes.
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.arc(c, c, c * Math.SQRT2, -geometry.cellAngle / 2, geometry.cellAngle / 2);
    ctx.closePath();
    ctx.clip();

    // The previous field through the step's transform, faded by the trail.
    ctx.globalAlpha = plan.feedback.trail;
    if (config.trailDesaturate > 0) ctx.filter = `saturate(${Math.round((1 - config.trailDesaturate) * 100)}%)`;
    // Zoom and rotate around the (possibly orbiting) pivot, then offset.
    const cx = c + plan.feedback.centerX * px;
    const cy = c + plan.feedback.centerY * py;
    ctx.translate(cx + plan.feedback.offsetX * px, cy + plan.feedback.offsetY * py);
    ctx.rotate(plan.feedback.rotation);
    ctx.scale(plan.feedback.zoom, plan.feedback.zoom);
    ctx.translate(-cx, -cy);
    ctx.drawImage(this.cellRead, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.filter = 'none';

    const drawStamps = (target: CanvasRenderingContext2D) => {
      for (const stamp of plan.stamps) {
        const asset = assets[stamp.assetIndex];
        const source = asset.gifData ? asset.gifData.frames[stamp.frameIndex]?.image : asset.image;
        if (!source) continue;
        const height = stamp.scale * py;
        const width = height * stamp.aspect;
        target.save();
        target.globalAlpha = stamp.alpha;
        target.translate(c + stamp.x * px, c + stamp.y * py);
        target.rotate(stamp.rotation);
        target.drawImage(source, -width / 2, -height / 2, width, height);
        target.restore();
      }
    };
    if (config.stampSymmetry === 'slice') drawStamps(ctx);
    ctx.restore();

    // Tile the wedge into the next field. Copies only meet along shared
    // edges, so adding them (premultiplied) is exact there.
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.globalAlpha = 1;
    out.globalCompositeOperation = 'source-over';
    out.clearRect(0, 0, this.cell, this.cell);
    out.globalCompositeOperation = 'lighter';
    // Only the +x wedge has pixels. Include a transparent border for
    // bilinear filtering when rotating its axis-aligned bounds.
    const left = Math.max(0, Math.floor(c) - 2);
    const top = Math.max(0, Math.floor(c - c * Math.tan(geometry.cellAngle / 2)) - 2);
    const w = this.cell - left;
    const h = this.cell - 2 * top;
    for (const copy of wedgeCopies(geometry)) {
      out.setTransform(1, 0, 0, 1, c, c);
      out.rotate(copy.rotation);
      if (copy.mirrored) out.scale(1, -1);
      out.drawImage(this.wedge, left, top, w, h, left - c, top - c, w, h);
    }
    out.setTransform(1, 0, 0, 1, 0, 0);
    out.globalCompositeOperation = 'source-over';

    if (config.stampSymmetry === 'hybrid') drawStamps(out);
    [this.cellRead, this.cellWrite] = [this.cellWrite, this.cellRead];
  }

  private storeCheckpoint(step: number): void {
    if (!this.cellRead) return;
    if (this.checkpoints.length >= MAX_CHECKPOINTS) this.checkpoints.shift();
    const copy = makeCell(this.cell, this.live);
    const ctx = copy.getContext('2d');
    if (ctx) ctx.drawImage(this.cellRead, 0, 0);
    this.checkpoints.push({ step, canvas: copy });
  }

  // ------------------------------------------------------------------ pass 2

  /** Show the field over the output canvas, rotated by the spin. */
  private compose(config: KaleidoConfig, simT: number, width: number, height: number): HTMLCanvasElement {
    const ctx = this.output.getContext('2d');
    if (!ctx || !this.cellRead) return this.output;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.rotate(mandalaRotation(config, simT));
    ctx.drawImage(this.cellRead, -this.cell / 2, -this.cell / 2);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return this.output;
  }
}
