import { hashInt } from './model';

/**
 * Macroblock artifacts modelled on damaged inter-frame video, all built from
 * existing image content so empty background never shows corruption:
 * - `stale`: a neighbouring block repeated in place, as if a reference block was mis-addressed;
 * - `smear`: one pixel row streaked down across several blocks, like lost residuals;
 * - `bleed`: the incoming GIF's colour over the frozen image's luminance, slightly misregistered;
 * - `pixelate`: the block collapsed to a few flat cells, like dropped DCT coefficients.
 */
export type CorruptionKind = 'stale' | 'smear' | 'bleed' | 'pixelate';

export interface CorruptionOp {
  kind: CorruptionKind;
  /**
   * stale: signed horizontal source offset in blocks (±1 or ±2);
   * smear: streak length in blocks (2–5);
   * bleed: signed horizontal misregistration in eighths of a block (−4…4);
   * pixelate: cells per block side (2–4).
   */
  amount: number;
}

const KINDS: readonly CorruptionKind[] = ['stale', 'smear', 'bleed', 'pixelate'];
/** Simulation ticks an artifact holds before re-rolling; offsets stagger blocks. */
export const CORRUPTION_HOLD_TICKS = 4;
/** Longest smear streak, in blocks. */
export const MAX_SMEAR_BLOCKS = 5;

/** Chance that a glitched block shows an artifact this hold period. */
export function corruptionChance(corruption: number, motionMag: number, nearFrontier: boolean): number {
  if (corruption <= 0) return 0;
  return Math.min(1, corruption * (0.18 + motionMag * 0.45 + (nearFrontier ? 0.35 : 0)));
}

/** Deterministic artifact for a glitched block at a simulation tick, or null for none. */
export function pickBlockCorruption(
  col: number,
  row: number,
  tick: number,
  seed: number,
  corruption: number,
  motionMag: number,
  nearFrontier: boolean
): CorruptionOp | null {
  const chance = corruptionChance(corruption, motionMag, nearFrontier);
  if (chance <= 0) return null;
  const bucket = Math.floor((tick + (hashInt(col, row, seed) & 7)) / CORRUPTION_HOLD_TICKS);
  const roll = (hashInt(col * 31 + bucket, row * 17 + bucket, seed ^ 0x9e37) & 0xffff) / 65536;
  if (roll >= chance) return null;

  const h = hashInt(col, row, bucket ^ seed);
  const kind = KINDS[h % KINDS.length];
  const a = h >>> 8;
  switch (kind) {
    case 'stale': return { kind, amount: (a & 1 ? 1 : -1) * (1 + ((a >>> 1) & 1)) };
    case 'smear': return { kind, amount: 2 + (a % (MAX_SMEAR_BLOCKS - 1)) };
    case 'bleed': return { kind, amount: (a % 9) - 4 };
    case 'pixelate': return { kind, amount: 2 + (a % 3) };
  }
}
