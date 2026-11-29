import { describe, expect, it } from 'vitest';
import { MAX_MOTION_FRACTION } from './layout';
import { NO_MOTION, type GifMotionField } from './motionField';
import { decodeMotionComponent, encodeMotionComponent, MOTION_ZERO, packMotionFrame } from './motionPacking';

const roundTrip = (v: number) => {
  const n = encodeMotionComponent(v);
  return decodeMotionComponent(n >> 8, n & 0xff);
};

describe('motion packing', () => {
  it('encodes zero exactly, so static cells never drift', () => {
    expect(encodeMotionComponent(0)).toBe(MOTION_ZERO);
    expect(roundTrip(0)).toBe(0);
  });

  it('round-trips the full component range within half a step', () => {
    const step = MAX_MOTION_FRACTION / 32767;
    for (const v of [MAX_MOTION_FRACTION, -MAX_MOTION_FRACTION, 0.01234, -0.0371, 1 / 128, -2.5 / 128]) {
      expect(Math.abs(roundTrip(v) - v)).toBeLessThanOrEqual(step / 2 + 1e-12);
    }
  });

  it('keeps sub-pixel precision on a full-frame layer at the strongest displacement', () => {
    // 1920 px layer, Motion displacement 3 (strength 4.2): one step of error stays far below a pixel.
    const errorPx = (MAX_MOTION_FRACTION / 32767) * 1920 * 4.2;
    expect(errorPx).toBeLessThan(0.02);
  });

  it('clamps out-of-range and non-finite input', () => {
    expect(encodeMotionComponent(1)).toBe(65535);
    expect(encodeMotionComponent(-1)).toBe(1);
    expect(encodeMotionComponent(Number.NaN)).toBe(MOTION_ZERO);
  });

  it('packs a frame as (vx hi, vx lo, vy hi, vy lo) per cell', () => {
    const field: GifMotionField = {
      cols: 2,
      rows: 1,
      frameCount: 2,
      vectors: new Float32Array([0, 0, 0, 0, 0.02, -0.01, 0, 0]),
      magnitudes: new Float32Array(4),
      confidence: new Float32Array(4)
    };
    const texels = packMotionFrame(field, 1);
    expect(texels).toHaveLength(8);
    expect(decodeMotionComponent(texels[0], texels[1])).toBeCloseTo(0.02, 5);
    expect(decodeMotionComponent(texels[2], texels[3])).toBeCloseTo(-0.01, 5);
    expect(decodeMotionComponent(texels[4], texels[5])).toBe(0);
    expect(decodeMotionComponent(texels[6], texels[7])).toBe(0);
  });

  it('packs zero motion for a field with no data', () => {
    const texels = packMotionFrame(NO_MOTION, 0);
    expect([...texels]).toEqual([MOTION_ZERO >> 8, 0, MOTION_ZERO >> 8, 0]);
  });
});
