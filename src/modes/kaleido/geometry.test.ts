import { describe, expect, it } from 'vitest';
import { applySpiral, radialCopy, foldAngle, mandalaRotation, resolveWedgeGeometry, wedgeCopies } from './geometry';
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

describe('foldAngle', () => {
  const sample = (g: ReturnType<typeof resolveWedgeGeometry>) =>
    Array.from({ length: 41 }, (_, i) => (i / 40 - 0.5) * 0.98 * g.cellAngle);

  it('is the identity inside the unit cell', () => {
    for (const mirror of [false, true]) {
      const g = resolveWedgeGeometry(config({ segments: 6, mirror }));
      for (const a of sample(g)) expect(foldAngle(g, a)).toBeCloseTo(a, 10);
    }
  });

  it('always lands inside the unit cell', () => {
    for (const segments of [2, 3, 7, 32]) {
      for (const mirror of [false, true]) {
        const g = resolveWedgeGeometry(config({ segments, mirror }));
        for (let theta = -7; theta <= 7; theta += 0.013) {
          expect(Math.abs(foldAngle(g, theta))).toBeLessThanOrEqual(g.cellAngle / 2 + 1e-9);
        }
      }
    }
  });

  it('inverts every wedge copy, so the copies tile the circle the fold reads', () => {
    for (const segments of [2, 5, 8, 32]) {
      for (const mirror of [false, true]) {
        const g = resolveWedgeGeometry(config({ segments, mirror }));
        const copies = wedgeCopies(g);
        expect(copies.length).toBe(mirror ? 2 * segments : segments);
        for (const copy of copies) {
          for (const a of sample(g)) {
            const theta = copy.rotation + (copy.mirrored ? -a : a);
            expect(foldAngle(g, theta)).toBeCloseTo(a, 9);
          }
        }
      }
    }
  });

  it('is continuous across mirrored seams', () => {
    const g = resolveWedgeGeometry(config({ segments: 8, mirror: true }));
    const seam = g.cellAngle / 2;
    expect(foldAngle(g, seam - 1e-6)).toBeCloseTo(foldAngle(g, seam + 1e-6), 5);
    const between = g.segmentAngle / 2;
    expect(foldAngle(g, between - 1e-6)).toBeCloseTo(foldAngle(g, between + 1e-6), 5);
  });
});

describe('mandalaRotation', () => {
  it('is the spin as a pure function of time', () => {
    expect(mandalaRotation(config({ spin: 0 }), 5)).toBe(0);
    expect(mandalaRotation(config({ spin: 90 }), 2)).toBeCloseTo(Math.PI);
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

it('seeds +x, cancels spin for Upright and faces outward after Spiral for Radial', () => {
  const c = config({ spin: -45, copies: 4 });
  expect(radialCopy(c, 200, 0, 2)).toEqual({ x: 200, y: 0, rotation: Math.PI / 2 });
  expect(radialCopy(c, 200, 1, 2).y).toBeCloseTo(200);
  const radial = config({ ...c, spiral: 90, orientation: 'radial' });
  for (let i = 0; i < 4; i++) {
    const { x, y, rotation } = radialCopy(radial, 480, i, 2);
    expect(x).toBeCloseTo(480 * Math.cos(Math.PI / 4 + i * Math.PI / 2));
    expect(Math.sin(rotation)).toBeCloseTo(x / 480);
    expect(-Math.cos(rotation)).toBeCloseTo(y / 480);
  }
});
