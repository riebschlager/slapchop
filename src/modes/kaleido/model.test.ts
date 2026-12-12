import { describe, expect, it } from 'vitest';
import { DEFAULT_KALEIDO, normalizeKaleido } from './model';

describe('normalizeKaleido', () => {
  it('returns defaults for empty input', () => {
    expect(normalizeKaleido()).toEqual(DEFAULT_KALEIDO);
    expect(normalizeKaleido(null)).toEqual(DEFAULT_KALEIDO);
  });

  it('clamps numeric fields to their limits and rounds integers', () => {
    const c = normalizeKaleido({
      segments: 99,
      spiral: 500,
      spin: -999,
      stampInterval: 0,
      sourceScale: 42,
      scaleVariation: -3,
      sourceLife: 100,
      drift: 9999,
      gifSpeed: 10,
      bloom: 20,
      swirl: 999,
      driftX: -9999,
      driftY: 9999,
      trail: 5,
      sourceOpacity: -1,
      tintStrength: 7,
      trailDesaturate: -7,
      seed: 1.9
    });
    expect(c.segments).toBe(32);
    expect(c.spiral).toBe(180);
    expect(c.spin).toBe(-180);
    expect(c.stampInterval).toBe(0.05);
    expect(c.sourceScale).toBe(1.5);
    expect(c.scaleVariation).toBe(0);
    expect(c.sourceLife).toBe(10);
    expect(c.drift).toBe(400);
    expect(c.gifSpeed).toBe(4);
    expect(c.bloom).toBe(1.8);
    expect(c.swirl).toBe(180);
    expect(c.driftX).toBe(-400);
    expect(c.driftY).toBe(400);
    expect(c.trail).toBe(1);
    expect(c.sourceOpacity).toBe(0);
    expect(c.tintStrength).toBe(1);
    expect(c.trailDesaturate).toBe(0);
    expect(c.seed).toBe(2);
  });

  it('clamps the motion oscillators and keeps periods positive', () => {
    const c = normalizeKaleido({
      bloomSwing: 9, bloomPeriod: 0, swirlSwing: -5, swirlPeriod: 999,
      orbitRadius: 9999, orbitPeriod: -1, motionWander: 2
    });
    expect(c.bloomSwing).toBe(1);
    expect(c.bloomPeriod).toBe(0.5);
    expect(c.swirlSwing).toBe(0);
    expect(c.swirlPeriod).toBe(120);
    expect(c.orbitRadius).toBe(400);
    expect(c.orbitPeriod).toBe(0.5);
    expect(c.motionWander).toBe(1);
  });

  it('starts with motion off', () => {
    const c = normalizeKaleido({});
    expect([c.bloomSwing, c.swirlSwing, c.orbitRadius]).toEqual([0, 0, 0]);
  });

  it('floors segments at 2 and keeps bloom invertible', () => {
    expect(normalizeKaleido({ segments: 1 }).segments).toBe(2);
    expect(normalizeKaleido({ bloom: 0.1 }).bloom).toBe(0.5);
  });

  it('rejects unknown source modes and malformed colors', () => {
    expect(normalizeKaleido({ sourceMode: 'paint' as never }).sourceMode).toBe('center');
    expect(normalizeKaleido({ sourceMode: 'drift' }).sourceMode).toBe('drift');
    expect(normalizeKaleido({ backgroundColor: 'red' }).backgroundColor).toBe(DEFAULT_KALEIDO.backgroundColor);
    expect(normalizeKaleido({ tintColor: '#fff' }).tintColor).toBe(DEFAULT_KALEIDO.tintColor);
    expect(normalizeKaleido({ backgroundColor: '#12ABef' }).backgroundColor).toBe('#12ABef');
  });

  it('keeps booleans strict', () => {
    expect(normalizeKaleido({ mirror: false }).mirror).toBe(false);
    expect(normalizeKaleido({ mirror: 'no' as never }).mirror).toBe(DEFAULT_KALEIDO.mirror);
  });

  it('is idempotent', () => {
    const once = normalizeKaleido({ segments: 6, bloom: 1.4, sourceMode: 'drift', seed: 42 });
    expect(normalizeKaleido(once)).toEqual(once);
  });
});

it('defaults to Slice and bounds Hybrid input, including nonfinite values', () => {
  expect(normalizeKaleido({ stampSymmetry: 'whole' as never, orientation: 'random' as never,
    innerRadius: NaN, hybridDrift: Infinity, fit: 0 as never })).toEqual(DEFAULT_KALEIDO);
  expect(normalizeKaleido({ copies: 88, generations: 8, hybridScale: -1, innerRadius: -2,
    generationInterval: 60, hybridDrift: 500 })).toMatchObject({
    copies: 12, generations: 4, hybridScale: 0.05, innerRadius: 0.01, generationInterval: 10, hybridDrift: 400
  });
  expect(normalizeKaleido({ copies: 1, generations: 1.8, generationInterval: 0 }))
    .toMatchObject({ copies: 2, generations: 2, generationInterval: 0.1 });
});
