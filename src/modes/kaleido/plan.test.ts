import { describe, expect, it } from 'vitest';
import { DEFAULT_KALEIDO, type KaleidoConfig } from './model';
import {
  KALEIDO_SIM_FPS,
  kaleidoOscillator,
  MAX_ACTIVE_SOURCES,
  resolveKaleidoFeedback,
  resolveKaleidoStamps,
  resolveKaleidoStep,
  sourceSpawn
} from './plan';

const library = (length: number) => Array.from({ length }, (_, i) => ({ id: String(i), name: 'still', src: 'still' }));

const config = (overrides: Partial<KaleidoConfig> = {}): KaleidoConfig =>
  ({ ...DEFAULT_KALEIDO, ...overrides });

describe('sourceSpawn', () => {
  it('is a pure function of (config, spawnIndex)', () => {
    const a = sourceSpawn(config({ seed: 7 }), 12);
    const b = sourceSpawn(config({ seed: 7 }), 12);
    expect(a).toEqual(b);
  });

  it('differs across seeds and spawn indices', () => {
    const a = sourceSpawn(config({ seed: 7 }), 12);
    const b = sourceSpawn(config({ seed: 8 }), 12);
    const c = sourceSpawn(config({ seed: 7 }), 13);
    expect(a).not.toEqual(b);
    expect(a).not.toEqual(c);
  });

  it('pins the center source to the middle with an unbounded life', () => {
    const spawn = sourceSpawn(config({ sourceMode: 'center', drift: 60 }), 5);
    expect(spawn.baseX).toBe(0);
    expect(spawn.baseY).toBe(0);
    expect(spawn.driftSpeed).toBe(0);
    expect(spawn.diesStep).toBe(Infinity);
    expect(spawn.bornStep).toBe(0);
  });

  it('schedules drift spawns on the stamp interval', () => {
    const c = config({ sourceMode: 'drift', stampInterval: 0.5, sourceLife: 2 });
    expect(sourceSpawn(c, 0).bornStep).toBe(0);
    expect(sourceSpawn(c, 3).bornStep).toBe(Math.round(3 * 0.5 * KALEIDO_SIM_FPS));
    expect(sourceSpawn(c, 3).diesStep).toBe(sourceSpawn(c, 3).bornStep + 2 * KALEIDO_SIM_FPS);
  });
});

describe('resolveKaleidoStamps', () => {
  it('returns nothing without assets', () => {
    expect(resolveKaleidoStamps(config(), library(0), 10)).toEqual([]);
  });

  it('stamps the center source every step', () => {
    const stamps = resolveKaleidoStamps(config({ sourceMode: 'center' }), library(2), 0);
    expect(stamps).toHaveLength(1);
    expect(stamps[0].x).toBe(0);
    expect(stamps[0].y).toBe(0);
    expect(stamps[0].alpha).toBe(DEFAULT_KALEIDO.sourceOpacity);
  });

  it('keeps drift sources alive for their lifetime and moves them outward', () => {
    const c = config({ sourceMode: 'drift', stampInterval: 0.5, sourceLife: 2, drift: 100 });
    const born = Math.round(2 * 0.5 * KALEIDO_SIM_FPS); // spawn 2's birth step
    const early = resolveKaleidoStamps(c, library(3), born);
    const spawn2 = early.find(s => s.spawnIndex === 2);
    expect(spawn2).toBeDefined();
    const later = resolveKaleidoStamps(c, library(3), born + KALEIDO_SIM_FPS);
    const moved = later.find(s => s.spawnIndex === 2)!;
    const dist = Math.hypot(moved.x, moved.y) - Math.hypot(spawn2!.x, spawn2!.y);
    expect(dist).toBeGreaterThan(0); // drifted outward
    // Dead after sourceLife seconds.
    const dead = resolveKaleidoStamps(c, library(3), born + 2 * KALEIDO_SIM_FPS + 1);
    expect(dead.find(s => s.spawnIndex === 2)).toBeUndefined();
  });

  it('caps concurrent sources', () => {
    const c = config({ sourceMode: 'drift', stampInterval: 0.05, sourceLife: 10 });
    const stamps = resolveKaleidoStamps(c, library(4), 30 * 9);
    expect(stamps.length).toBeLessThanOrEqual(MAX_ACTIVE_SOURCES);
  });

  it('wraps asset indices to the library', () => {
    const c = config({ sourceMode: 'drift', stampInterval: 0.5, shuffle: false });
    const stamps = resolveKaleidoStamps(c, library(2), Math.round(5 * 0.5 * KALEIDO_SIM_FPS));
    for (const stamp of stamps) {
      expect(stamp.assetIndex).toBeGreaterThanOrEqual(0);
      expect(stamp.assetIndex).toBeLessThan(2);
    }
  });

  it('is deterministic for the same inputs', () => {
    const c = config({ sourceMode: 'drift', seed: 3 });
    const a = resolveKaleidoStamps(c, library(4), 77);
    const b = resolveKaleidoStamps(c, library(4), 77);
    expect(a).toEqual(b);
  });
});

describe('resolveKaleidoFeedback', () => {
  it('converts per-second rates into per-step factors', () => {
    const f = resolveKaleidoFeedback(config({ bloom: 2, trail: 0.25, swirl: 30, driftX: 60, driftY: -60 }));
    const dt = 1 / KALEIDO_SIM_FPS;
    expect(f.zoom).toBeCloseTo(Math.pow(2, dt));
    expect(f.trail).toBeCloseTo(Math.pow(0.25, dt));
    expect(f.rotation).toBeCloseTo(Math.PI / 6 * dt);
    expect(f.offsetX).toBeCloseTo(60 * dt);
    expect(f.offsetY).toBeCloseTo(-60 * dt);
  });

  it('compounds to the per-second rate over one second of steps', () => {
    const f = resolveKaleidoFeedback(config({ bloom: 1.5, trail: 0.5 }));
    let zoom = 1;
    let trail = 1;
    for (let i = 0; i < KALEIDO_SIM_FPS; i++) { zoom *= f.zoom; trail *= f.trail; }
    expect(zoom).toBeCloseTo(1.5);
    expect(trail).toBeCloseTo(0.5);
  });
});

describe('kaleidoOscillator', () => {
  const channels = ['bloom', 'swirl', 'orbitX', 'orbitY'] as const;

  it('stays within [-1, 1] at any wander', () => {
    for (const motionWander of [0, 0.35, 1]) {
      for (const channel of channels) {
        for (let t = 0; t < 30; t += 0.37) {
          expect(Math.abs(kaleidoOscillator(config({ motionWander }), channel, t, 7))).toBeLessThanOrEqual(1 + 1e-12);
        }
      }
    }
  });

  it('repeats exactly every period, so exports of whole periods loop', () => {
    for (const motionWander of [0, 0.6, 1]) {
      for (const channel of channels) {
        for (const t of [0, 1.3, 4.2]) {
          const c = config({ seed: 31, motionWander });
          expect(kaleidoOscillator(c, channel, t + 5, 5)).toBeCloseTo(kaleidoOscillator(c, channel, t, 5), 9);
          expect(kaleidoOscillator(c, channel, t + 10, 5)).toBeCloseTo(kaleidoOscillator(c, channel, t, 5), 9);
        }
      }
    }
  });

  it('is seeded and independent per channel', () => {
    const a = config({ seed: 3 });
    expect(kaleidoOscillator(a, 'bloom', 1.7, 6)).toBe(kaleidoOscillator(config({ seed: 3 }), 'bloom', 1.7, 6));
    expect(kaleidoOscillator(a, 'bloom', 1.7, 6)).not.toBe(kaleidoOscillator(config({ seed: 4 }), 'bloom', 1.7, 6));
    expect(kaleidoOscillator(a, 'orbitX', 1.7, 6)).not.toBe(kaleidoOscillator(a, 'orbitY', 1.7, 6));
  });
});

describe('resolveKaleidoFeedback motion', () => {
  it('holds the transform constant with motion off (the pre-V20 look)', () => {
    const c = config({ bloom: 1.2, swirl: 15 });
    const first = resolveKaleidoFeedback(c, 0);
    for (const step of [1, 77, 900]) expect(resolveKaleidoFeedback(c, step)).toEqual(first);
    expect(first.centerX).toBe(0);
    expect(first.centerY).toBe(0);
  });

  it('breathes bloom across 1 when the swing exceeds the base bloom', () => {
    const c = config({ bloom: 1.06, bloomSwing: 0.4, bloomPeriod: 4 });
    const zooms = Array.from({ length: 4 * KALEIDO_SIM_FPS }, (_, step) => resolveKaleidoFeedback(c, step).zoom);
    expect(Math.max(...zooms)).toBeGreaterThan(1);
    expect(Math.min(...zooms)).toBeLessThan(1);
    // Per-second bloom stays within bloom × e^(±swing).
    const dt = 1 / KALEIDO_SIM_FPS;
    for (const z of zooms) {
      expect(Math.log(z) / dt).toBeLessThanOrEqual(Math.log(1.06) + 0.4 + 1e-9);
      expect(Math.log(z) / dt).toBeGreaterThanOrEqual(Math.log(1.06) - 0.4 - 1e-9);
    }
  });

  it('reverses swirl when the swing exceeds it', () => {
    const c = config({ swirl: 10, swirlSwing: 40, swirlPeriod: 3 });
    const rotations = Array.from({ length: 3 * KALEIDO_SIM_FPS }, (_, step) => resolveKaleidoFeedback(c, step).rotation);
    expect(Math.max(...rotations)).toBeGreaterThan(0);
    expect(Math.min(...rotations)).toBeLessThan(0);
  });

  it('orbits the pivot within the radius and repeats each period', () => {
    const c = config({ orbitRadius: 150, orbitPeriod: 2 });
    const period = 2 * KALEIDO_SIM_FPS;
    for (let step = 0; step < period; step += 3) {
      const f = resolveKaleidoFeedback(c, step);
      expect(Math.abs(f.centerX)).toBeLessThanOrEqual(150 + 1e-9);
      expect(Math.abs(f.centerY)).toBeLessThanOrEqual(150 + 1e-9);
      const later = resolveKaleidoFeedback(c, step + period);
      expect(later.centerX).toBeCloseTo(f.centerX, 6);
      expect(later.centerY).toBeCloseTo(f.centerY, 6);
    }
  });

  it('reaches the renderers through the step plan', () => {
    const c = config({ bloomSwing: 0.5, swirlSwing: 30, orbitRadius: 100 });
    expect(resolveKaleidoStep(c, library(1), 40).feedback).toEqual(resolveKaleidoFeedback(c, 40));
    expect(resolveKaleidoStep(c, library(1), 40).feedback).not.toEqual(resolveKaleidoStep(c, library(1), 41).feedback);
  });
});

describe('resolveKaleidoStep', () => {
  it('exposes the step time in seconds', () => {
    expect(resolveKaleidoStep(config(), library(1), 45).time).toBeCloseTo(1.5);
  });

  it('changes when the config changes', () => {
    const a = resolveKaleidoStep(config({ seed: 1 }), library(2), 50);
    const b = resolveKaleidoStep(config({ seed: 2 }), library(2), 50);
    expect(a).not.toEqual(b);
  });
});

describe('Infinite Bloom', () => {
  const c = config({ stampSymmetry: 'hybrid', generationInterval: 0.35, copies: 2, hybridDrift: 90 });
  const assets = library(4);
  const at = (step: number) => resolveKaleidoStamps(c, assets, step);

  it('uses the same rounded interval for indexing, age and retirement even hours in', () => {
    expect(at(0)).toHaveLength(2);
    expect(at(10)).toHaveLength(2);
    expect(at(11)).toHaveLength(4);
    expect(at(32)[0].alpha).toBeLessThan(1);
    expect(at(33).map(s => s.spawnIndex)).toEqual([1, 1, 2, 2, 3, 3]);
    const late = at(50000 * 11 + 4);
    expect(late.map(s => s.assetIndex)).toEqual([2, 2, 3, 3, 0, 0]);
    expect(late[4].x).toBeCloseTo(c.innerRadius * 1080 + 12);
    expect(late[0].x - late[4].x).toBeCloseTo(66);
  });

  it('shuffles each pass repeatably without adjacent duplicates', () => {
    const sequence = (seed: number, count = 4) => Array.from({ length: 40 }, (_, i) =>
      resolveKaleidoStamps({ ...c, seed, shuffle: true }, library(count), i * 11).at(-1)?.assetIndex);
    const ids = sequence(12);
    expect(sequence(12)).toEqual(ids);
    expect(sequence(7)).not.toEqual(ids);
    for (let i = 0; i < ids.length; i += 4) expect(new Set(ids.slice(i, i + 4)).size).toBe(4);
    for (const order of [ids, sequence(12, 2)]) {
      expect(order.slice(1).every((id, i) => id !== order[i])).toBe(true);
    }
  });

  it('bounds a single repeated still to 48 copies and supports an empty library', () => {
    expect(resolveKaleidoStamps(c, [], 50)).toEqual([]);
    const stamps = resolveKaleidoStamps({ ...c, copies: 12, generations: 4 }, library(1), 50);
    expect(stamps).toHaveLength(48);
    expect(stamps.every(s => s.assetIndex === 0 && s.frameIndex === -1)).toBe(true);
  });

  it('fits decoded diagonals and keeps copies in phase as the GIF advances', () => {
    const frames = [0, 100].map(startTimeMs => ({
      startTimeMs, endTimeMs: startTimeMs + 100, delayMs: 100, image: {} as HTMLCanvasElement
    }));
    const mixed = [{ ...assets[0], width: 10, height: 10,
      gifData: { width: 400, height: 100, totalDurationMs: 200, frames } }, assets[1]];
    const fit = { ...c, copies: 6 };
    const stamps = resolveKaleidoStamps(fit, mixed, 0);
    expect(stamps.every(s => s.phase === stamps[0].phase && s.frameIndex === stamps[0].frameIndex)).toBe(true);
    expect(stamps[0].aspect).toBe(4);
    expect(stamps[0].scale * Math.hypot(4, 1)).toBeCloseTo(0.95 * c.innerRadius * 1080);
    expect(resolveKaleidoStamps(fit, mixed, 3)[0].frameIndex).not.toBe(stamps[0].frameIndex);
    expect(resolveKaleidoStamps({ ...fit, fit: false }, mixed, 0)[0].scale).toBe(c.hybridScale * 1080);
    expect(resolveKaleidoStamps(fit, mixed, 11).at(-1)?.frameIndex).toBe(-1);
  });
});
