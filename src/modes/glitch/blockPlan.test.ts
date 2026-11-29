import { describe, expect, it } from 'vitest';
import { blockRecoveryThreshold, RECOVERY_FRONTIER } from './blocks';
import {
  BLOCK_BLEED,
  BLOCK_CLEAN,
  BLOCK_FEEDBACK,
  BLOCK_OUTSIDE,
  BLOCK_PIXELATE,
  BLOCK_SMEAR,
  BLOCK_STALE,
  type BlockPlan,
  EDGE_DOWN,
  EDGE_LEFT,
  EDGE_RIGHT,
  EDGE_UP,
  packBlockStates,
  planClock,
  planGlitchBlocks,
  STATE_PARAM_ZERO
} from './blockPlan';
import { pickBlockCorruption } from './corruption';
import type { LayerBounds } from './layout';
import { motionCellAt } from './layout';
import { DEFAULT_GLITCH, normalizeGlitch } from './model';
import type { GifMotionField } from './motionField';

function field(cols: number, rows: number, frames: number): GifMotionField {
  const n = cols * rows * frames;
  const magnitudes = new Float32Array(n);
  for (let i = 0; i < n; i++) magnitudes[i] = (i * 37 % 101) / 100;
  return { cols, rows, frameCount: frames, vectors: new Float32Array(n * 2), magnitudes, confidence: new Float32Array(n) };
}

function rotatedBounds(): LayerBounds {
  const rot = 0.3;
  const cx = 300, cy = 400, w = 360, h = 240;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const halfW = (Math.abs(w * cos) + Math.abs(h * sin)) / 2;
  const halfH = (Math.abs(w * sin) + Math.abs(h * cos)) / 2;
  return { cx, cy, w, h, cos, sin, x0: Math.floor(cx - halfW), y0: Math.floor(cy - halfH), x1: Math.ceil(cx + halfW), y1: Math.ceil(cy + halfH) };
}

describe('planGlitchBlocks', () => {
  const config = normalizeGlitch({ corruption: 1, recoveryPattern: 'motion' });
  const bounds = rotatedBounds();
  const mf = field(8, 8, 3);
  const input = { bounds, blockPx: 24, width: 540, config, seed: 9876, progress: 0.35, tick: 41, field: mf, frameIdx: 2 };

  it("makes the CPU renderer's per-block recovery and corruption decisions", () => {
    const plan = planGlitchBlocks(input);
    const kinds = { stale: BLOCK_STALE, smear: BLOCK_SMEAR, bleed: BLOCK_BLEED, pixelate: BLOCK_PIXELATE };
    const seen = new Set<number>();
    for (let br = 0; br < plan.rows; br++) {
      for (let bc = 0; bc < plan.cols; bc++) {
        const px = bounds.x0 + bc * 24;
        const py = bounds.y0 + br * 24;
        const bw = Math.min(24, bounds.x1 - px);
        const bh = Math.min(24, bounds.y1 - py);
        const cell = motionCellAt(bounds, 8, 8, px + bw / 2, py + bh / 2);
        const mag = cell < 0 ? 0 : mf.magnitudes[2 * 64 + cell];
        const threshold = blockRecoveryThreshold('motion', bc, br, plan.cols, plan.rows, 9876, mag);
        const op = cell < 0 || 0.35 >= threshold ? null : pickBlockCorruption(bc, br, 41, 9876, 1, mag, threshold - 0.35 < RECOVERY_FRONTIER);
        const expected = cell < 0 ? BLOCK_OUTSIDE : 0.35 >= threshold ? BLOCK_CLEAN : op ? kinds[op.kind] : BLOCK_FEEDBACK;
        const k = plan.kind[br * plan.cols + bc];
        expect(k).toBe(expected);
        seen.add(k);
      }
    }
    expect(seen.size).toBeGreaterThanOrEqual(6);
  });

  it('clamps stale reads to the bounds and bleed reads to the output', () => {
    const plan = planGlitchBlocks({ ...input, progress: 0 });
    for (let i = 0; i < plan.kind.length; i++) {
      const px = bounds.x0 + (i % plan.cols) * 24;
      const bw = Math.min(24, bounds.x1 - px);
      const sx = px + plan.param[i];
      if (plan.kind[i] === BLOCK_STALE) {
        expect(sx).toBeGreaterThanOrEqual(bounds.x0);
        expect(sx + bw).toBeLessThanOrEqual(bounds.x1);
      }
      if (plan.kind[i] === BLOCK_BLEED) {
        expect(sx).toBeGreaterThanOrEqual(0);
        expect(sx + bw).toBeLessThanOrEqual(540);
      }
      if (plan.kind[i] === BLOCK_SMEAR) expect(plan.param[i] % 24 === 0 || bounds.y0 + Math.floor(i / plan.cols) * 24 + plan.param[i] === bounds.y1).toBe(true);
    }
  });

  it('recovers every block once progress reaches 1, and corrupts none at zero corruption', () => {
    expect(planGlitchBlocks({ ...input, progress: 1 }).kind.every(k => k === BLOCK_CLEAN || k === BLOCK_OUTSIDE)).toBe(true);
    const calm = planGlitchBlocks({ ...input, progress: 0, config: { ...DEFAULT_GLITCH, corruption: 0 } });
    expect([...calm.kind].every(k => k === BLOCK_CLEAN || k === BLOCK_OUTSIDE || k === BLOCK_FEEDBACK)).toBe(true);
  });
});

describe('packBlockStates', () => {
  const column = (kinds: number[], params: number[]): BlockPlan => ({
    cols: 1, rows: kinds.length, blockPx: 10, kind: Uint8Array.from(kinds), param: Int32Array.from(params)
  });
  const unpack = (texels: Uint8Array, i: number) => ({
    kind: texels[i * 4], up: texels[i * 4 + 1] & 7, param: texels[i * 4 + 2] * 256 + texels[i * 4 + 3] - STATE_PARAM_ZERO
  });

  it('packs signed parameters', () => {
    const texels = packBlockStates(column([BLOCK_STALE, BLOCK_BLEED, BLOCK_PIXELATE], [-48, 7, 3]));
    expect(unpack(texels, 0)).toEqual({ kind: BLOCK_STALE, up: 0, param: -48 });
    expect(unpack(texels, 1)).toEqual({ kind: BLOCK_BLEED, up: 0, param: 7 });
    expect(unpack(texels, 2)).toEqual({ kind: BLOCK_PIXELATE, up: 0, param: 3 });
  });

  it('shows the nearest streak at or above that reaches each block, as later rows draw over earlier ones', () => {
    // Row 0 streaks 5 blocks; row 1 streaks 2 blocks over it; rows 3–4 still show row 0's streak.
    const texels = packBlockStates(column(
      [BLOCK_SMEAR, BLOCK_SMEAR, BLOCK_CLEAN, BLOCK_STALE, BLOCK_FEEDBACK, BLOCK_PIXELATE],
      [50, 20, 0, -10, 0, 2]
    ));
    expect([0, 1, 2, 3, 4, 5].map(i => unpack(texels, i))).toEqual([
      { kind: BLOCK_SMEAR, up: 1, param: 50 },
      { kind: BLOCK_SMEAR, up: 1, param: 20 },
      { kind: BLOCK_SMEAR, up: 2, param: 20 },
      { kind: BLOCK_SMEAR, up: 4, param: 50 },
      { kind: BLOCK_SMEAR, up: 5, param: 50 },
      { kind: BLOCK_PIXELATE, up: 0, param: 2 }
    ]);
  });

  it('ends a streak clipped by the bounds inside its last block', () => {
    const texels = packBlockStates(column([BLOCK_SMEAR, BLOCK_FEEDBACK, BLOCK_FEEDBACK], [15, 0, 0]));
    expect(unpack(texels, 1)).toEqual({ kind: BLOCK_SMEAR, up: 2, param: 15 });
    expect(unpack(texels, 2).kind).toBe(BLOCK_FEEDBACK);
  });

  it('marks the sides of glitched blocks that border a recovered block, but not off-GIF or streaked ones', () => {
    // 3 × 3 grid: the centre is glitched; left recovered, right off the GIF,
    // above recovered, below recovered but covered by a streak from the centre.
    const plan: BlockPlan = {
      cols: 3, rows: 3, blockPx: 10,
      kind: Uint8Array.from([
        BLOCK_FEEDBACK, BLOCK_CLEAN, BLOCK_FEEDBACK,
        BLOCK_CLEAN, BLOCK_SMEAR, BLOCK_OUTSIDE,
        BLOCK_FEEDBACK, BLOCK_CLEAN, BLOCK_FEEDBACK
      ]),
      param: Int32Array.from([0, 0, 0, 0, 20, 0, 0, 0, 0])
    };
    const texels = packBlockStates(plan);
    const edges = (i: number) => texels[i * 4 + 1] >> 3;
    expect(edges(4)).toBe(EDGE_LEFT | EDGE_UP);
    expect(texels[4 * 4 + 1] & 7).toBe(1);
    expect(edges(0)).toBe(EDGE_RIGHT | EDGE_DOWN);
    expect(edges(2)).toBe(EDGE_LEFT);
    expect(edges(1)).toBe(0);
    expect(edges(5)).toBe(0);
    expect(edges(6)).toBe(EDGE_UP);
    // Streaked from the centre, so it is glitched, with no recovered neighbour.
    expect(texels[7 * 4]).toBe(BLOCK_SMEAR);
    expect(edges(7)).toBe(0);
    expect(edges(8)).toBe(0);
  });
});

describe('planClock', () => {
  const spec = { spawnTime: 1.5 } as Parameters<typeof planClock>[0];
  const config = normalizeGlitch({ glitchDuration: 2 });

  it('takes progress at the simulation tick, so decisions hold between ticks', () => {
    const a = planClock(spec, 2.0 + 0.001, config);
    const b = planClock(spec, 2.0 + 0.03, config);
    expect(a).toEqual(b);
    expect(a).toEqual({ tick: 60, progress: 0.25 });
    expect(planClock(spec, 2.0 + 1 / 30 + 0.001, config).tick).toBe(61);
  });

  it('matches continuous progress at whole steps, as exports sample them', () => {
    // frame / 30 · 30 floors one step low at some frames (123, 245–247, …);
    // spawn each sample 1 s earlier so its progress sits mid-glitch.
    for (let frame = 30; frame < 3000; frame++) {
      const t = frame / 30;
      const mid = { spawnTime: t - 1 } as Parameters<typeof planClock>[0];
      expect(planClock(mid, t, config).progress).toBeCloseTo(0.5, 12);
    }
  });
});
