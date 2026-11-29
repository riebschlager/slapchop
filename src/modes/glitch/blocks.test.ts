import { describe, expect, it } from 'vitest';
import { blockRecoveryThreshold } from './blocks';
import type { GlitchRecoveryPattern } from './model';

const PATTERNS: GlitchRecoveryPattern[] = ['clustered', 'scattered', 'motion', 'sweep'];

function grid(pattern: GlitchRecoveryPattern, seed = 3, mag = 0.5, cols = 12, rows = 10): number[][] {
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) =>
    blockRecoveryThreshold(pattern, c, r, cols, rows, seed, mag)));
}

describe('blockRecoveryThreshold', () => {
  it('stays in [0, 1] and is deterministic for every pattern', () => {
    for (const pattern of PATTERNS) {
      const a = grid(pattern);
      expect(a).toEqual(grid(pattern));
      expect(a.flat().every(v => v >= 0 && v <= 1)).toBe(true);
    }
  });

  it('changes layout with the seed', () => {
    for (const pattern of PATTERNS) expect(grid(pattern, 3)).not.toEqual(grid(pattern, 4));
  });

  it('makes high-motion blocks recover later in the motion pattern', () => {
    const calm = grid('motion', 3, 0).flat();
    const busy = grid('motion', 3, 1).flat();
    calm.forEach((v, i) => expect(busy[i]).toBeGreaterThan(v));
  });

  it('recovers a sweep from one side of the layer to the other', () => {
    const g = grid('sweep', 5);
    const colMeans = g[0].map((_, c) => g.reduce((s, row) => s + row[c], 0) / g.length);
    const rowMeans = g.map(row => row.reduce((s, v) => s + v, 0) / row.length);
    const spread = (xs: number[]) => Math.abs(xs[xs.length - 1] - xs[0]);
    expect(Math.max(spread(colMeans), spread(rowMeans))).toBeGreaterThan(0.4);
  });
});
