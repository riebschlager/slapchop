import { GlitchRecoveryPattern, hashInt } from './model';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Glitch progress in [0, 1] at which a macroblock snaps to the clean incoming
 * GIF. Shared by every renderer so recovery order matches between them.
 */
export function blockRecoveryThreshold(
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

/** Blocks this close to recovering get more corruption, so the recovery edge reads as unstable. */
export const RECOVERY_FRONTIER = 0.14;
