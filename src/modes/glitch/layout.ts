import type { CanvasSize } from '../../lib/canvasSize';
import type { GlitchConfig, GlitchLayerSpec } from './model';
import type { GifMotionField } from './motionField';
import { ANALYSIS_SIZE, SEARCH_RADIUS } from './motionAnalysis';

/**
 * Output-pixel geometry shared by every GIF Glitch renderer, so block grids,
 * motion lookups, and per-step block shifts agree exactly between them.
 */

/** Output-pixel geometry of a layer: its rotated quad and clamped axis-aligned bounds. */
export interface LayerBounds {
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

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Largest motion-field component as a fraction of the GIF's size: the search
 * radius plus the half-pixel sub-pixel refinement, in analysis pixels.
 */
export const MAX_MOTION_FRACTION = (SEARCH_RADIUS + 0.5) / ANALYSIS_SIZE;

/** Multiplier from motion-field vectors (in layer pixels) to the per-step block shift. */
export function displacementStrength(config: GlitchConfig): number {
  return config.motionDisplacement * 1.4;
}

export function layerBounds(spec: GlitchLayerSpec, width: number, height: number, design: CanvasSize): LayerBounds | null {
  const sx = width / design.width;
  const sy = height / design.height;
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
  const x1 = Math.min(width, Math.ceil(cx + halfW));
  const y1 = Math.min(height, Math.ceil(cy + halfH));
  if (x1 <= x0 || y1 <= y0) return null;
  return { cx, cy, w, h, cos, sin, x0, y0, x1, y1 };
}

/** Macroblock side in output pixels. */
export function blockSizePx(config: GlitchConfig, width: number, design: CanvasSize): number {
  return Math.max(4, Math.round(config.blockSize * (width / design.width)));
}

/** Motion-field cell under an output pixel, or -1 when it falls outside the rotated GIF. */
export function motionCellAt(b: LayerBounds, cols: number, rows: number, px: number, py: number): number {
  const dx = px - b.cx;
  const dy = py - b.cy;
  const u = (dx * b.cos + dy * b.sin) / b.w + 0.5;
  const v = (-dx * b.sin + dy * b.cos) / b.h + 0.5;
  if (u < 0 || u >= 1 || v < 0 || v >= 1) return -1;
  return Math.floor(v * rows) * cols + Math.floor(u * cols);
}

/**
 * Pixels a feedback image needs around a layer's bounds so one step's block
 * shifts never read outside it. Reads beyond the bounds land on the frozen
 * scene, which never changes there, so one step's worth is enough however
 * far motion accumulates.
 */
export function feedbackPadding(b: LayerBounds, strength: number): { x: number; y: number } {
  const reach = MAX_MOTION_FRACTION * Math.max(0, strength);
  // |round(lx·cos − ly·sin)| ≤ ceil(|lx|·|cos| + |ly|·|sin|), with |lx| ≤ F·w and |ly| ≤ F·h.
  return {
    x: Math.ceil(reach * (b.w * Math.abs(b.cos) + b.h * Math.abs(b.sin))),
    y: Math.ceil(reach * (b.w * Math.abs(b.sin) + b.h * Math.abs(b.cos)))
  };
}

/** A layer's bounds padded for its largest block shift, clamped to the output. */
export function feedbackRegion(b: LayerBounds, strength: number, width: number, height: number): PixelRect {
  const pad = feedbackPadding(b, strength);
  const x = Math.max(0, b.x0 - pad.x);
  const y = Math.max(0, b.y0 - pad.y);
  return {
    x,
    y,
    width: Math.min(width, b.x1 + pad.x) - x,
    height: Math.min(height, b.y1 + pad.y) - y
  };
}

/**
 * Top-left of the feedback block that moves onto block (px, py) this step,
 * or null when the block stays put. `clamp` bounds the read: the output for
 * full-frame feedback, the feedback region otherwise.
 */
export function blockShiftSource(
  b: LayerBounds,
  mf: GifMotionField,
  frameIdx: number,
  strength: number,
  px: number,
  py: number,
  bw: number,
  bh: number,
  clamp: PixelRect
): { x: number; y: number } | null {
  const cell = motionCellAt(b, mf.cols, mf.rows, px + bw / 2, py + bh / 2);
  if (cell < 0) return null;

  const vIdx = (frameIdx * mf.cols * mf.rows + cell) * 2;
  // Vectors are fractions of the GIF's size; scale to layer pixels,
  // then rotate into output space with the layer.
  const lx = (mf.vectors[vIdx] ?? 0) * b.w;
  const ly = (mf.vectors[vIdx + 1] ?? 0) * b.h;
  if (lx === 0 && ly === 0) return null;
  const dx = Math.round((lx * b.cos - ly * b.sin) * strength);
  const dy = Math.round((lx * b.sin + ly * b.cos) * strength);
  if (dx === 0 && dy === 0) return null;

  return {
    x: Math.max(clamp.x, Math.min(clamp.x + clamp.width - bw, px - dx)),
    y: Math.max(clamp.y, Math.min(clamp.y + clamp.height - bh, py - dy))
  };
}
