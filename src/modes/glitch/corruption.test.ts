import { describe, expect, it } from 'vitest';
import { CORRUPTION_HOLD_TICKS, corruptionChance, pickBlockCorruption, type CorruptionOp } from './corruption';

function sample(corruption: number, mag = 0, frontier = false, tick = 0, seed = 7): (CorruptionOp | null)[] {
  const out: (CorruptionOp | null)[] = [];
  for (let row = 0; row < 40; row++) for (let col = 0; col < 40; col++) {
    out.push(pickBlockCorruption(col, row, tick, seed, corruption, mag, frontier));
  }
  return out;
}

describe('pickBlockCorruption', () => {
  it('never corrupts when corruption is zero', () => {
    expect(sample(0, 1, true).every(op => op === null)).toBe(true);
    expect(corruptionChance(0, 1, true)).toBe(0);
  });

  it('is deterministic for the same block, tick, and seed', () => {
    expect(sample(0.8, 0.5, true, 42)).toEqual(sample(0.8, 0.5, true, 42));
  });

  it('corrupts roughly at the requested chance and more near motion and the recovery frontier', () => {
    const rate = (ops: (CorruptionOp | null)[]) => ops.filter(Boolean).length / ops.length;
    const calm = rate(sample(0.5));
    const busy = rate(sample(0.5, 1, true));
    expect(calm).toBeGreaterThan(corruptionChance(0.5, 0, false) - 0.04);
    expect(calm).toBeLessThan(corruptionChance(0.5, 0, false) + 0.04);
    expect(busy).toBeGreaterThan(calm * 3);
  });

  it('uses every artifact kind with amounts in their documented ranges', () => {
    const ops = sample(1, 1, true).filter((op): op is CorruptionOp => op !== null);
    expect(new Set(ops.map(op => op.kind))).toEqual(new Set(['stale', 'smear', 'bleed', 'pixelate']));
    for (const op of ops) {
      if (op.kind === 'stale') expect([-2, -1, 1, 2]).toContain(op.amount);
      if (op.kind === 'smear') expect([2, 3, 4, 5]).toContain(op.amount);
      if (op.kind === 'bleed') expect([-4, -3, -2, -1, 0, 1, 2, 3, 4]).toContain(op.amount);
      if (op.kind === 'pixelate') expect([2, 3, 4]).toContain(op.amount);
    }
  });

  it('holds artifacts for several ticks instead of flickering every step', () => {
    let same = 0;
    let total = 0;
    for (let tick = 0; tick < CORRUPTION_HOLD_TICKS * 10; tick++) {
      const a = sample(0.6, 0.5, false, tick);
      const b = sample(0.6, 0.5, false, tick + 1);
      a.forEach((op, i) => { total++; if (JSON.stringify(op) === JSON.stringify(b[i])) same++; });
    }
    expect(same / total).toBeGreaterThan(0.6);
  });
});
