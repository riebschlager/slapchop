import { blockRecoveryThreshold, RECOVERY_FRONTIER } from './blocks';
import { MAX_SMEAR_BLOCKS, pickBlockCorruption } from './corruption';
import { type LayerBounds, motionCellAt } from './layout';
import type { GlitchConfig, GlitchLayerSpec } from './model';
import type { GifMotionField } from './motionField';
import { glitchProgress, SIM_FPS } from './timeline';

/**
 * Per-macroblock composite decisions for one glitching layer at one moment,
 * shared by every renderer so recovery order and artifacts match exactly.
 * Renderers decide only how each block looks.
 */

/** The incoming GIF frame: the block has recovered. */
export const BLOCK_CLEAN = 0;
/** The feedback image as is. */
export const BLOCK_FEEDBACK = 1;
/** Feedback from the block `param` px to the side (already clamped to the bounds). */
export const BLOCK_STALE = 2;
/** Feedback luminance with the incoming frame's colour, read `param` px to the side. */
export const BLOCK_BLEED = 3;
/** Feedback collapsed to `param` × `param` flat cells. */
export const BLOCK_PIXELATE = 4;
/**
 * Feedback, plus a streak of the block's top rows stretched `param` px down.
 * Streaks draw after every block, over whatever the rows below show.
 */
export const BLOCK_SMEAR = 5;
/**
 * The incoming GIF frame, because the block's centre lies outside the rotated
 * GIF: it carries only the anti-aliased edge. It looks like BLOCK_CLEAN but
 * isn't a recovery, so it never softens a neighbour's edge.
 */
export const BLOCK_OUTSIDE = 6;

export interface BlockPlan {
  cols: number;
  rows: number;
  /** Block side in output pixels; the grid starts at the bounds' top-left. */
  blockPx: number;
  /** BLOCK_* per block, row-major. */
  kind: Uint8Array;
  /** Kind-specific value per block (see the BLOCK_* docs); 0 otherwise. */
  param: Int32Array;
}

export interface BlockPlanInput {
  bounds: LayerBounds;
  blockPx: number;
  /** Output width, which bounds the bleed read. */
  width: number;
  config: GlitchConfig;
  /** Layer seed. */
  seed: number;
  /** Glitch progress in [0, 1]. */
  progress: number;
  /** Simulation tick, which paces artifact re-rolls. */
  tick: number;
  field: GifMotionField;
  /** The incoming GIF frame shown now. */
  frameIdx: number;
}

/**
 * Simulation tick and glitch progress for a layer's block decisions at
 * simulation time `simT`. Progress is taken at the start of the current
 * simulation step, not at `simT`: decisions then change at most once per
 * step, like feedback, rather than on every display frame, so renderers can
 * reuse a composite between steps.
 *
 * The step is rounded like the timeline's (with a 1e-6 tolerance), so an
 * export frame at a whole step uses exactly its own progress even when
 * `simT · SIM_FPS` lands a hair below the integer. `tick`, which paces
 * artifact re-rolls, keeps its original plain floor so artifacts are
 * unchanged.
 */
export function planClock(spec: GlitchLayerSpec, simT: number, config: GlitchConfig): { tick: number; progress: number } {
  const step = Math.floor(simT * SIM_FPS + 1e-6);
  return { tick: Math.floor(simT * SIM_FPS), progress: glitchProgress(spec, step / SIM_FPS, config) };
}

export function planGlitchBlocks(input: BlockPlanInput): BlockPlan {
  const { bounds: b, blockPx, config, field: mf } = input;
  const cols = Math.max(1, Math.ceil((b.x1 - b.x0) / blockPx));
  const rows = Math.max(1, Math.ceil((b.y1 - b.y0) / blockPx));
  const kind = new Uint8Array(cols * rows);
  const param = new Int32Array(cols * rows);
  const mfOffset = input.frameIdx * mf.cols * mf.rows;

  for (let br = 0; br < rows; br++) {
    const py = b.y0 + br * blockPx;
    const bh = Math.min(blockPx, b.y1 - py);
    for (let bc = 0; bc < cols; bc++) {
      const px = b.x0 + bc * blockPx;
      const bw = Math.min(blockPx, b.x1 - px);
      const i = br * cols + bc;
      const cell = motionCellAt(b, mf.cols, mf.rows, px + bw / 2, py + bh / 2);
      // Blocks centred outside the rotated GIF only carry its anti-aliased
      // edge; show them clean so nothing pops in when the layer settles.
      if (cell < 0) {
        kind[i] = BLOCK_OUTSIDE;
        continue;
      }

      const mag = mf.magnitudes[mfOffset + cell] ?? 0;
      const threshold = blockRecoveryThreshold(config.recoveryPattern, bc, br, cols, rows, input.seed, mag);
      if (input.progress >= threshold) continue;

      const op = pickBlockCorruption(bc, br, input.tick, input.seed, config.corruption, mag, threshold - input.progress < RECOVERY_FRONTIER);
      if (!op) {
        kind[i] = BLOCK_FEEDBACK;
      } else if (op.kind === 'stale') {
        kind[i] = BLOCK_STALE;
        param[i] = Math.max(b.x0, Math.min(b.x1 - bw, px + op.amount * blockPx)) - px;
      } else if (op.kind === 'bleed') {
        kind[i] = BLOCK_BLEED;
        param[i] = Math.max(0, Math.min(input.width - bw, px + Math.round(op.amount * blockPx / 8))) - px;
      } else if (op.kind === 'pixelate') {
        kind[i] = BLOCK_PIXELATE;
        param[i] = op.amount;
      } else {
        kind[i] = BLOCK_SMEAR;
        param[i] = Math.min(op.amount * blockPx, b.y1 - py);
      }
    }
  }
  return { cols, rows, blockPx, kind, param };
}

/** Offset that makes a packed signed parameter unsigned. */
export const STATE_PARAM_ZERO = 32768;

/** Neighbour bits in a packed state: which sides border a block that shows the clean frame. */
export const EDGE_LEFT = 1;
export const EDGE_RIGHT = 2;
export const EDGE_UP = 4;
export const EDGE_DOWN = 8;

/**
 * RGBA8 texels (`cols × rows`) for the GPU composite:
 * (kind, streak rows above + 1 | recovered-neighbour bits << 3, param hi, param lo),
 * with param offset by STATE_PARAM_ZERO.
 *
 * Streaks are resolved here. One always spans whole blocks (its length is a
 * whole number of blocks, or reaches the bounds), and later rows draw over
 * earlier ones, so each block shows the nearest streak at or above it in its
 * column that reaches it. Such a block packs as BLOCK_SMEAR with that
 * streak's length, and a smear block always shows its own streak.
 *
 * The neighbour bits mark the sides of a glitched block that border a block
 * showing the recovered frame (after streaks), for the GPU's recovery ring.
 */
export function packBlockStates(plan: BlockPlan, out = new Uint8Array(plan.cols * plan.rows * 4)): Uint8Array {
  const { cols, rows, blockPx, kind, param } = plan;
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      const i = br * cols + bc;
      let k = kind[i];
      let up = 0;
      let p = param[i];
      for (let r = br; r >= Math.max(0, br - MAX_SMEAR_BLOCKS + 1); r--) {
        const j = r * cols + bc;
        if (kind[j] === BLOCK_SMEAR && br < r + Math.ceil(param[j] / blockPx)) {
          k = BLOCK_SMEAR;
          up = br - r + 1;
          p = param[j];
          break;
        }
      }
      const v = Math.max(0, Math.min(65535, p + STATE_PARAM_ZERO));
      out[i * 4] = k;
      out[i * 4 + 1] = up;
      out[i * 4 + 2] = v >> 8;
      out[i * 4 + 3] = v & 0xff;
    }
  }
  // Second pass: neighbours' final kinds are known now.
  const showsRecovered = (bc: number, br: number) =>
    bc >= 0 && br >= 0 && bc < cols && br < rows && out[(br * cols + bc) * 4] === BLOCK_CLEAN;
  for (let br = 0; br < rows; br++) {
    for (let bc = 0; bc < cols; bc++) {
      const i = br * cols + bc;
      const k = out[i * 4];
      if (k === BLOCK_CLEAN || k === BLOCK_OUTSIDE) continue;
      const edges = (showsRecovered(bc - 1, br) ? EDGE_LEFT : 0) | (showsRecovered(bc + 1, br) ? EDGE_RIGHT : 0)
        | (showsRecovered(bc, br - 1) ? EDGE_UP : 0) | (showsRecovered(bc, br + 1) ? EDGE_DOWN : 0);
      out[i * 4 + 1] |= edges << 3;
    }
  }
  return out;
}
