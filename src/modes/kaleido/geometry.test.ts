import { describe, expect, it } from 'vitest';
import { applySpiral, resolveWedgeGeometry, segmentRotation } from './geometry';
import { DEFAULT_KALEIDO, type KaleidoConfig } from './model';

const config = (overrides: Partial<KaleidoConfig> = {}): KaleidoConfig =>
  ({ ...DEFAULT_KALEIDO, ...overrides });

describe('resolveWedgeGeometry', () => {
  it('splits the circle evenly', () => {
    expect(resolveWedgeGeometry(config({ segments: 8 })).segmentAngle).toBeCloseTo(Math.PI / 4);
    expect(resolveWedgeGeometry(config({ segments: 3 })).segmentAngle).toBeCloseTo((Math.PI * 2) / 3);
  });

  it('halves the unit cell when mirroring', () => {
    const mirrored = resolveWedgeGeometry(config({ segments: 8, mirror: true }));
    expect(mirrored.cellAngle).toBeCloseTo(Math.PI / 8);
    expect(mirrored.mirrored).toBe(true);
    const plain = resolveWedgeGeometry(config({ segments: 8, mirror: false }));
    expect(plain.cellAngle).toBeCloseTo(plain.segmentAngle);
  });

  it('cells tile the full circle without mirroring', () => {
    const segments = 6;
    const geometry = resolveWedgeGeometry(config({ segments, mirror: false }));
    expect(geometry.segmentAngle * segments).toBeCloseTo(Math.PI * 2);
  });
});

describe('segmentRotation', () => {
  it('places segments at multiples of the segment angle', () => {
    const geometry = resolveWedgeGeometry(config({ segments: 8, spin: 0 }));
    expect(segmentRotation(geometry, config({ segments: 8, spin: 0 }), 0, 0)).toBe(0);
    expect(segmentRotation(geometry, config({ segments: 8, spin: 0 }), 3, 0)).toBeCloseTo(3 * Math.PI / 4);
  });

  it('adds the spin as a pure function of time', () => {
    const geometry = resolveWedgeGeometry(config({ segments: 8, spin: 90 }));
    const DEG = Math.PI / 180;
    expect(segmentRotation(geometry, config({ segments: 8, spin: 90 }), 0, 2)).toBeCloseTo(180 * DEG);
  });
});

describe('applySpiral', () => {
  it('is the identity at zero spiral', () => {
    expect(applySpiral(config({ spiral: 0 }), 120, -60)).toEqual({ x: 120, y: -60 });
    expect(applySpiral(config({ spiral: 45 }), 0, 0)).toEqual({ x: 0, y: 0 });
  });

  it('rotates points in proportion to their radius', () => {
    const c = config({ spiral: 90 }); // quarter turn at the reference half height
    const inner = applySpiral(c, 540, 0);
    const outer = applySpiral(c, 1080, 0);
    expect(inner.y).toBeGreaterThan(0); // positive spiral rotates the point away from +x
    expect(Math.hypot(outer.x, outer.y)).toBeCloseTo(1080);
    // A full quarter-turn happens at the reference half height (960), so at
    // radius 1080 the point has rotated 101.25 degrees (sin ≈ 0.98).
    expect(outer.y).toBeGreaterThan(1050);
    expect(Math.hypot(inner.x, inner.y)).toBeCloseTo(540);
  });

  it('preserves radius for off-axis points', () => {
    const c = config({ spiral: -30 });
    const p = applySpiral(c, 300, 400);
    expect(Math.hypot(p.x, p.y)).toBeCloseTo(500);
  });
});
