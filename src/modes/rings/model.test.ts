import { describe, expect, it } from 'vitest';
import { DEFAULT_RINGS, DEFAULT_RINGS_POSITION_NOISE, DEFAULT_RINGS_SIZE_MOTION, normalizeRings, resolveRings, ringCardOffset, ringCardSize, RingsAsset, RingsConfig, RingsPositionNoise, RingsSizeMotion } from './model';

const assets: RingsAsset[] = [
  { id: 'a', name: 'wide.gif', src: 'a', width: 400, height: 200 },
  { id: 'b', name: 'tall.gif', src: 'b', width: 100, height: 300 }
];

describe('ring flight', () => {
  it('repeats exactly one source per ring and preserves its aspect ratio', () => {
    const items = resolveRings(assets, DEFAULT_RINGS, 0.25);
    expect(items).toHaveLength(DEFAULT_RINGS.gifsPerRing * DEFAULT_RINGS.ringCount);
    for (const id of new Set(items.map(item => item.ringIndex))) {
      const ring = items.filter(item => item.ringIndex === id);
      expect(new Set(ring.map(item => item.asset.id)).size).toBe(1);
      for (const item of ring) expect(item.width / item.height).toBeCloseTo(item.asset.width! / item.asset.height!);
    }
  });
  it('is deterministic for shuffled and reverse flight, independent of frame order', () => {
    const c = { ...DEFAULT_RINGS, speed: -900, shuffle: true };
    const first = resolveRings(assets, c, 100);
    resolveRings(assets, c, 0);
    expect(resolveRings(assets, c, 100)).toEqual(first);
    expect(first.every(item => Number.isFinite(item.x) && item.width > 0)).toBe(true);
  });
  it('keeps ring identities across a camera crossing with continuous projection', () => {
    const c = { ...DEFAULT_RINGS, speed: 700, spacing: 700 };
    const before = resolveRings(assets, c, 0.99999).find(item => item.ringIndex === 3)!;
    const after = resolveRings(assets, c, 1.00001).find(item => item.ringIndex === 3)!;
    expect(before.asset).toBe(after.asset);
    expect(Math.abs(before.x - after.x)).toBeLessThan(0.1);
  });
  it('stops travel and animation independently and shares playback within each ring', () => {
    const c = { ...DEFAULT_RINGS, speed: 0, rotationSpeed: 0, gifSpeed: 0 };
    expect(resolveRings(assets, c, 10)).toEqual(resolveRings(assets, c, 0));
  });
  it('caps allocations and rejects non-finite persisted settings', () => {
    expect(normalizeRings({ gifsPerRing: 1e9, ringCount: -1, fov: NaN, speed: Infinity }))
      .toMatchObject({ gifsPerRing: 48, ringCount: 4, fov: 74, speed: 900 });
    expect(resolveRings([], DEFAULT_RINGS, 0)).toEqual([]);
  });
});

describe('ring card size motion', () => {
  const withMotion = (updates: Partial<RingsSizeMotion>): RingsConfig =>
    normalizeRings({ ...DEFAULT_RINGS, gifSize: 300, sizeMotion: { ...DEFAULT_RINGS_SIZE_MOTION, ...updates } });

  it('uses the static GIF size when sweep and noise are off', () => {
    expect(ringCardSize(withMotion({}), 4, 2, 1.3)).toBe(300);
  });

  it('sweeps between the user range at the configured speed', () => {
    const c = withMotion({ sweep: true, min: 100, max: 500, speed: 0.5, ringSpread: 0 });
    expect(ringCardSize(c, 0, 0, 0)).toBeCloseTo(300);
    expect(ringCardSize(c, 0, 0, 0.5)).toBeCloseTo(500);
    expect(ringCardSize(c, 0, 0, 1.5)).toBeCloseTo(100);
  });

  it('travels the sweep down the corridor by ring spread', () => {
    const c = withMotion({ sweep: true, min: 100, max: 500, speed: 1, ringSpread: 0.25 });
    // Ring 1 at t reaches the phase ring 0 had a quarter cycle earlier.
    expect(ringCardSize(c, 1, 0, 0.5)).toBeCloseTo(ringCardSize(c, 0, 0, 0.25));
  });

  it('adds bounded, deterministic noise that differs per card', () => {
    const c = withMotion({ noise: true, noiseAmplitude: 100, noisePeriod: 0.5 });
    const samples = Array.from({ length: 200 }, (_, index) => ringCardSize(c, index % 9, index % 5, index * 0.037));
    expect(samples.every(size => size >= 200 && size <= 400)).toBe(true);
    expect(new Set(samples.map(size => size.toFixed(3))).size).toBeGreaterThan(100);
    expect(ringCardSize(c, 2, 1, 3.3)).not.toBe(ringCardSize(c, 2, 2, 3.3));
  });

  it('keeps card size positive and scales projected sprites', () => {
    const c = { ...withMotion({ noise: true, noiseAmplitude: 800 }), gifSize: 20 };
    for (let t = 0; t < 5; t += 0.1) expect(ringCardSize(c, 1, 1, t)).toBeGreaterThanOrEqual(1);
    const still = { ...DEFAULT_RINGS, speed: 0, rotationSpeed: 0 };
    const doubled = normalizeRings({ ...still, sizeMotion: { ...DEFAULT_RINGS_SIZE_MOTION, sweep: true, min: 640, max: 640 } });
    const base = resolveRings(assets, still, 0)[0];
    expect(resolveRings(assets, doubled, 0)[0].width).toBeCloseTo(base.width * 2);
  });

  it('defaults and clamps persisted size motion', () => {
    expect(normalizeRings({}).sizeMotion).toEqual(DEFAULT_RINGS_SIZE_MOTION);
    expect(normalizeRings({ sizeMotion: { sweep: true, min: -5, noisePeriod: 0, speed: NaN } as unknown as RingsSizeMotion }).sizeMotion)
      .toEqual({ ...DEFAULT_RINGS_SIZE_MOTION, sweep: true, min: 20, noisePeriod: 0.05 });
  });
});

describe('ring card rotation offset', () => {
  const still = { ...DEFAULT_RINGS, speed: 0, rotationSpeed: 0, twist: 0, cameraRoll: 0 };

  it('offsets radial and camera-parallel cards by the same angle', () => {
    for (const radialOrientation of [true, false]) {
      const base = resolveRings(assets, { ...still, radialOrientation }, 0);
      const turned = resolveRings(assets, { ...still, radialOrientation, gifRotation: 90 }, 0);
      turned.forEach((item, index) => {
        expect(item.rotation - base[index].rotation).toBeCloseTo(Math.PI / 2);
        expect(item.x).toBe(base[index].x);
      });
    }
  });

  it('defaults older configs to no offset and clamps persisted values', () => {
    const legacy: Partial<RingsConfig> = { ...DEFAULT_RINGS };
    delete legacy.gifRotation;
    expect(normalizeRings(legacy).gifRotation).toBe(0);
    expect(normalizeRings({ gifRotation: 720 }).gifRotation).toBe(180);
  });
});

describe('ring card position noise', () => {
  const still = { ...DEFAULT_RINGS, speed: 0, rotationSpeed: 0, twist: 0, cameraRoll: 0 };
  const withNoise = (updates: Partial<RingsPositionNoise>): RingsConfig =>
    normalizeRings({ ...still, positionNoise: { ...DEFAULT_RINGS_POSITION_NOISE, enabled: true, ...updates } });

  it('leaves positions untouched when disabled or at zero amplitude', () => {
    expect(ringCardOffset(normalizeRings(still), 3, 2, 1.7)).toEqual({ x: 0, y: 0 });
    expect(ringCardOffset(withNoise({ amplitude: 0 }), 3, 2, 1.7)).toEqual({ x: 0, y: 0 });
  });

  it('stays within amplitude, varies per card and axis, and is deterministic', () => {
    const c = withNoise({ amplitude: 200, period: 300, speed: 1 });
    const samples = Array.from({ length: 300 }, (_, index) => ringCardOffset(c, index % 11, index % 12, index * 0.041));
    expect(samples.every(({ x, y }) => Math.abs(x) <= 200 && Math.abs(y) <= 200)).toBe(true);
    expect(new Set(samples.map(({ x }) => x.toFixed(3))).size).toBeGreaterThan(200);
    expect(samples.some(({ x, y }) => Math.abs(x - y) > 1)).toBe(true);
    expect(ringCardOffset(c, 4, 1, 2.5)).toEqual(ringCardOffset(c, 4, 1, 2.5));
    expect(ringCardOffset(c, 4, 1, 2.5)).not.toEqual(ringCardOffset(c, 4, 2, 2.5));
  });

  it('holds still at zero speed and animates with speed', () => {
    const frozen = withNoise({ speed: 0 });
    expect(ringCardOffset(frozen, 2, 3, 0)).toEqual(ringCardOffset(frozen, 2, 3, 9));
    const moving = withNoise({ speed: 2 });
    expect(ringCardOffset(moving, 2, 3, 0)).not.toEqual(ringCardOffset(moving, 2, 3, 0.4));
  });

  it('moves neighboring cards together at long periods and apart at short ones', () => {
    const spread = (period: number) => {
      const c = withNoise({ amplitude: 100, period, speed: 0 });
      let total = 0;
      for (let ring = 1; ring < 20; ring++) {
        for (let card = 0; card < c.gifsPerRing; card++) {
          total += Math.abs(ringCardOffset(c, ring, card, 0).x - ringCardOffset(c, ring, (card + 1) % c.gifsPerRing, 0).x);
        }
      }
      return total;
    };
    expect(spread(5000)).toBeLessThan(spread(100) / 3);
  });

  it('shifts projected sprites by the world offset in perspective', () => {
    const c = withNoise({ amplitude: 400 });
    const base = resolveRings(assets, still, 0);
    const shifted = resolveRings(assets, c, 0);
    shifted.forEach((item, index) => {
      expect(item.width).toBe(base[index].width);
      expect(item.rotation).toBe(base[index].rotation);
    });
    expect(shifted.some((item, index) => Math.abs(item.x - base[index].x) > 1)).toBe(true);
  });

  it('defaults and clamps persisted position noise', () => {
    expect(normalizeRings({}).positionNoise).toEqual(DEFAULT_RINGS_POSITION_NOISE);
    expect(normalizeRings({ positionNoise: { enabled: true, amplitude: 9999, period: 0, speed: NaN } as unknown as RingsPositionNoise }).positionNoise)
      .toEqual({ ...DEFAULT_RINGS_POSITION_NOISE, enabled: true, amplitude: 1600, period: 50 });
  });
});

describe('tunnel geometry and vanishing point', () => {
  const still = { ...DEFAULT_RINGS, speed: 0, rotationSpeed: 0, twist: 0, cameraRoll: 0 };

  it('shifts all rings by vanishingX and vanishingY in screen space', () => {
    const base = resolveRings(assets, still, 0);
    const aimed = resolveRings(assets, { ...still, vanishingX: 240, vanishingY: -180 }, 0);
    aimed.forEach((item, index) => {
      expect(item.x - base[index].x).toBeCloseTo(240);
      expect(item.y - base[index].y).toBeCloseTo(-180);
      expect(item.width).toBeCloseTo(base[index].width);
    });
  });

  it('curves distant rings more strongly than near rings via curveX and curveY', () => {
    const base = resolveRings(assets, still, 0);
    const curved = resolveRings(assets, { ...still, curveX: 40, curveY: -20 }, 0);
    const nearDelta = Math.abs(curved[curved.length - 1].x - base[base.length - 1].x);
    const farDelta = Math.abs(curved[0].x - base[0].x);
    expect(farDelta).toBeGreaterThan(nearDelta);
  });

  it('stretches rings into ellipses with ringAspect and scales depth with taper', () => {
    const wide = resolveRings(assets, { ...still, ringAspect: 4, gifsPerRing: 4 }, 0);
    const rightCard = wide.find((_, i) => i % 4 === 0)!;
    const bottomCard = wide.find((_, i) => i % 4 === 1)!;
    expect(Math.abs(rightCard.x)).toBeGreaterThan(Math.abs(bottomCard.y) * 3.5);

    const base = resolveRings(assets, still, 0);
    const flared = resolveRings(assets, { ...still, taper: 0.5 }, 0);
    expect(Math.abs(flared[0].x)).toBeGreaterThan(Math.abs(base[0].x));
  });

  it('defaults legacy configs and clamps new tunnel fields', () => {
    const legacy: Partial<RingsConfig> = { ...DEFAULT_RINGS };
    delete legacy.vanishingX;
    delete legacy.curveX;
    delete legacy.ringAspect;
    delete legacy.taper;
    delete legacy.cameraPitch;
    delete legacy.cameraYaw;
    expect(normalizeRings(legacy)).toMatchObject({
      vanishingX: 0, vanishingY: 0, curveX: 0, curveY: 0, ringAspect: 1, taper: 0, cameraPitch: 0, cameraYaw: 0
    });
    expect(normalizeRings({ vanishingX: 5000, curveY: -5000, ringAspect: 0, taper: 10, cameraPitch: 200, cameraYaw: -360 })).toMatchObject({
      vanishingX: 1600, curveY: -120, ringAspect: 0.25, taper: 1.5, cameraPitch: 90, cameraYaw: -180
    });
  });

  it('rotates the camera in 3D via pitch and yaw and culls cards behind the camera', () => {
    const yawed = resolveRings(assets, { ...still, cameraYaw: 25 }, 0);
    const pitched = resolveRings(assets, { ...still, cameraPitch: 20 }, 0);
    const base = resolveRings(assets, still, 0);
    expect(yawed[0].x).not.toBeCloseTo(base[0].x);
    expect(pitched[0].y).not.toBeCloseTo(base[0].y);
    const turnedAround = resolveRings(assets, { ...still, cameraYaw: 180 }, 0);
    expect(turnedAround).toHaveLength(0);
  });

  it('inverts Z stacking order so smaller inner rings sit on top of larger outer rings', () => {
    const config = { ...still, ringCount: 4, gifsPerRing: 2 };
    const normal = resolveRings(assets, config, 0);
    const inverted = resolveRings(assets, { ...config, invertZ: true }, 0);
    expect(normal[0].ringIndex).toBe(4);
    expect(normal[normal.length - 1].ringIndex).toBe(1);
    expect(inverted[0].ringIndex).toBe(1);
    expect(inverted[inverted.length - 1].ringIndex).toBe(4);
    // Smaller distant rings come last (on top) and larger near rings come first (behind).
    expect(inverted[0].width).toBeGreaterThan(inverted[inverted.length - 1].width);
    // Per-ring card geometry and properties stay identical; only ring stacking reverses.
    for (const ringIndex of [1, 2, 3, 4]) {
      expect(inverted.filter(s => s.ringIndex === ringIndex)).toEqual(normal.filter(s => s.ringIndex === ringIndex));
    }
  });

  it('defaults invertZ to false for legacy configs and preserves valid booleans', () => {
    const legacy: Partial<RingsConfig> = { ...DEFAULT_RINGS };
    delete legacy.invertZ;
    expect(normalizeRings(legacy).invertZ).toBe(false);
    expect(normalizeRings({ invertZ: true }).invertZ).toBe(true);
    expect(normalizeRings({ invertZ: 'yes' as unknown as boolean }).invertZ).toBe(false);
  });
});

describe('animated curve, camera, and vanishing point', () => {
  const still = { ...DEFAULT_RINGS, speed: 0, rotationSpeed: 0, twist: 0, cameraRoll: 0, gifSpeed: 0 };

  it('animates tunnel curve over time and allows wave peaks past the static slider stop', () => {
    const zero = resolveRings(assets, { ...still, curveX: 0, curveY: 0 }, 0.25);
    const base = resolveRings(assets, { ...still, curveX: 100 }, 0.25);
    const at60 = resolveRings(assets, { ...still, curveX: 60 }, 0.25);
    const animated = resolveRings(assets, {
      ...still,
      curveX: 100,
      motionCurveX: { type: 'sine', speed: 1, amplitude: 60, phase: 0 },
      motionCurveY: { type: 'sine', speed: 1, amplitude: 40, phase: Math.PI / 2 }
    }, 0.25);
    // At t=0.25: sin(0.25*2π)=1 -> curveX=160 (past 120), cos=0 -> curveY=0.
    expect(animated[0].x - zero[0].x).toBeCloseTo((base[0].x - zero[0].x) + (at60[0].x - zero[0].x));
    expect(animated[0].y).toBeCloseTo(base[0].y);
  });

  it('animates camera offset and vanishing point deterministically', () => {
    const camConfig = {
      ...still,
      motionCameraX: { type: 'sine' as const, speed: 1, amplitude: 200, phase: 0 },
      motionCameraY: { type: 'noise' as const, speed: 1, amplitude: 150, phase: 0.5 }
    };
    const atQuarter = resolveRings(assets, camConfig, 0.25);
    const staticShifted = resolveRings(assets, { ...still, cameraX: 200 }, 0.25);
    expect(atQuarter[0].x).toBeCloseTo(staticShifted[0].x);
    expect(atQuarter[0].y).not.toBeCloseTo(staticShifted[0].y);
    expect(resolveRings(assets, camConfig, 0.25)).toEqual(atQuarter);

    const vanishConfig = {
      ...still,
      vanishingX: 50,
      motionVanishingX: { type: 'sine' as const, speed: 1, amplitude: 120, phase: 0 },
      motionVanishingY: { type: 'sine' as const, speed: 1, amplitude: 80, phase: Math.PI / 2 }
    };
    const v0 = resolveRings(assets, vanishConfig, 0);
    const vStatic = resolveRings(assets, { ...still, vanishingX: 50, vanishingY: 80 }, 0);
    expect(v0[0].x).toBeCloseTo(vStatic[0].x);
    expect(v0[0].y).toBeCloseTo(vStatic[0].y);
  });

  it('animates camera pitch, yaw, roll, and continuous roll speed with safe pitch/yaw clamping', () => {
    const pitched = resolveRings(assets, {
      ...still,
      cameraPitch: 70,
      motionCameraPitch: { type: 'sine', speed: 1, amplitude: 40, phase: 0 }
    }, 0.25);
    // 70 + 40 = 110 should clamp to 90° rather than flipping upside down.
    expect(pitched).toEqual(resolveRings(assets, { ...still, cameraPitch: 90 }, 0.25));

    const yawed = resolveRings(assets, {
      ...still,
      motionCameraYaw: { type: 'sine', speed: 1, amplitude: 30, phase: 0 }
    }, 0.25);
    expect(yawed).toEqual(resolveRings(assets, { ...still, cameraYaw: 30 }, 0.25));

    const rolled = resolveRings(assets, {
      ...still,
      cameraRoll: 15,
      cameraRollSpeed: 90,
      motionCameraRoll: { type: 'sine', speed: 1, amplitude: 30, phase: 0 }
    }, 0.25);
    // 15 + 90 * 0.25 + 30 = 67.5°
    expect(rolled).toEqual(resolveRings(assets, { ...still, cameraRoll: 67.5 }, 0.25));
  });

  it('defaults and validates persisted motion configs and cameraRollSpeed', () => {
    const legacy: Partial<RingsConfig> = { ...DEFAULT_RINGS };
    delete (legacy as Record<string, unknown>).cameraRollSpeed;
    expect(normalizeRings(legacy).cameraRollSpeed).toBe(0);
    expect(normalizeRings({ cameraRollSpeed: 999 }).cameraRollSpeed).toBe(90);

    const normalized = normalizeRings({
      motionCurveX: { type: 'none', speed: 1, amplitude: 50, phase: 0 },
      motionCameraPitch: { type: 'sine', speed: 99, amplitude: 500, phase: NaN },
      motionCameraRoll: { type: 'noise', speed: -2, amplitude: 100, phase: 1.2 },
      motionVanishingX: { type: 'bogus' as unknown as 'sine', speed: 1, amplitude: 10, phase: 0 }
    });
    expect(normalized.motionCurveX).toBeUndefined();
    expect(normalized.motionVanishingX).toBeUndefined();
    expect(normalized.motionCameraPitch).toEqual({ type: 'sine', speed: 10, amplitude: 45, phase: 0 });
    expect(normalized.motionCameraRoll).toEqual({ type: 'noise', speed: 0, amplitude: 100, phase: 1.2 });
  });
});
