import { describe, expect, it } from 'vitest';
import { cellSideFor, foldAngle, resolveWedgeGeometry, wedgeCopies } from './geometry';
import { DEFAULT_KALEIDO, normalizeKaleido, type KaleidoConfig } from './model';
import { KALEIDO_SIM_FPS, resolveKaleidoStep } from './plan';
import { isCheckpointStep, KaleidoSession, MAX_CHECKPOINTS } from './timeline';

/**
 * Structural parity: the GPU renderer and the Canvas 2D fallback must agree
 * on everything except per-pixel feedback accumulation (see
 * docs/architecture/kaleido-feedback.md). These tests pin the shared surface
 * both renderers derive from: the cell size, the wedge geometry, and the
 * per-step plan the session executes.
 */

const library = (length: number) => Array.from({ length }, (_, i) => ({ id: String(i), name: 'still', src: 'still' }));

const config = (overrides: Partial<KaleidoConfig> = {}): KaleidoConfig =>
  normalizeKaleido({ ...DEFAULT_KALEIDO, ...overrides });

const PORTRAIT = { width: 1080, height: 1920 };

describe('shared cell surface', () => {
  it('covers the frame corners plus half a stamp when uncapped', () => {
    for (const design of [PORTRAIT, { width: 1920, height: 1080 }, { width: 1080, height: 1080 }]) {
      for (const c of [config(), config({ sourceScale: 0.9, scaleVariation: 0.5 })]) {
        const side = cellSideFor(c, 540, 960, design);
        const px = Math.max(540 / design.width, 960 / design.height);
        const corner = Math.hypot(design.width, design.height) / 2 * px;
        const stamp = c.sourceScale * 1080 * (1 + c.scaleVariation) * px / 2;
        expect(side / 2).toBeGreaterThanOrEqual(corner + stamp);
      }
    }
  });

  it('caps GPU memory and stays identical for both renderers', () => {
    const c = config({ sourceScale: 1.5, scaleVariation: 1 });
    // Extreme stamps hit the 4096 cap on purpose (a 256 MB cell would not be);
    // content beyond the cap is clipped rather than grown unbounded.
    expect(cellSideFor(c, 1080, 1920, PORTRAIT)).toBeLessThanOrEqual(4096);
    expect(cellSideFor(c, 540, 960, PORTRAIT)).toBeLessThan(cellSideFor(c, 1080, 1920, PORTRAIT));
  });
});

describe('shared wedge geometry', () => {
  it('tiles the circle for every segment count, mirrored or not', () => {
    for (const segments of [2, 3, 8, 12, 32]) {
      for (const mirror of [false, true]) {
        const g = resolveWedgeGeometry(config({ segments, mirror }));
        const copies = mirror ? 2 * segments : segments;
        expect(g.cellAngle * copies).toBeCloseTo(Math.PI * 2);
      }
    }
  });

  it('tiles the field with copies the GPU fold maps back to the unit cell', () => {
    // Canvas 2D draws wedgeCopies; the GPU folds each pixel with foldAngle.
    const g = resolveWedgeGeometry(config({ segments: 6, mirror: true }));
    for (const copy of wedgeCopies(g)) {
      const a = g.cellAngle / 3;
      expect(foldAngle(g, copy.rotation + (copy.mirrored ? -a : a))).toBeCloseTo(a, 9);
    }
  });
});

describe('shared step plan', () => {
  it('gives both renderers the same stamps and transforms for a step range', () => {
    const c = config({ sourceMode: 'drift', seed: 9, segments: 5 });
    const plans = Array.from({ length: 90 }, (_, step) => resolveKaleidoStep(c, library(3), step));
    const again = Array.from({ length: 90 }, (_, step) => resolveKaleidoStep(c, library(3), step));
    expect(plans).toEqual(again);
    expect(plans.every(p => p.time === p.time)).toBe(true); // no NaNs
  });

  it('never asks the renderer to execute steps out of order', () => {
    const session = new KaleidoSession(false);
    const executed: number[] = [];
    const hooks = {
      reset() { executed.length = 0; },
      restoreCheckpoint: () => -1,
      step(step: number) { executed.push(step); },
      checkpoint() { /* count only */ }
    };
    session.advance(3, config(), PORTRAIT, hooks);
    expect(executed).toEqual(Array.from({ length: 91 }, (_, i) => i));
  });

  it('keeps the checkpoint budget bounded', () => {
    expect(MAX_CHECKPOINTS).toBeLessThanOrEqual(4);
    const steps = Array.from({ length: KALEIDO_SIM_FPS * 60 }, (_, i) => i);
    expect(steps.filter(isCheckpointStep).length).toBe(Math.floor((steps.length - 1) / 150));
  });
});

it('keeps live Hybrid stamps independent of folds and Slice-only settings', () => {
  const c = config({ stampSymmetry: 'hybrid', spin: 17, copies: 5 });
  const assets = library(3);
  const plan = resolveKaleidoStep(c, assets, 105);
  expect(plan.stamps).toHaveLength(15);
  expect(resolveKaleidoStep({ ...c, segments: 21, mirror: false, sourceMode: 'drift',
    sourceLife: 1, scaleVariation: 1, stampInterval: 0.8 }, assets, 105)).toEqual(plan);
  expect(cellSideFor(c, 540, 960, PORTRAIT)).toBe(cellSideFor({ ...c, hybridScale: 1.5 }, 540, 960, PORTRAIT));
});
