import { describe, expect, it } from 'vitest';
import type { GifData } from '../../types';
import { GlitchAsset, GlitchConfig, normalizeGlitch } from './model';
import {
  getFrameIndex,
  GlitchTimeline,
  glitchProgress,
  MAX_ACTIVE_LAYERS,
  MAX_LIVE_CATCHUP_STEPS,
  SIM_FPS,
  TimelineHooks,
  TimelineLayer
} from './timeline';

const design = { width: 1080, height: 1920 };

function asset(id: string, frameMs = [100, 100]): GlitchAsset {
  let end = 0;
  const frames = frameMs.map(ms => ({ endTimeMs: (end += ms) }));
  return { id, name: `${id}.gif`, src: id, gifData: { width: 100, height: 100, totalDurationMs: end, frames } as unknown as GifData };
}

function config(overrides: Partial<GlitchConfig> = {}): GlitchConfig {
  return normalizeGlitch({ spawnInterval: 1, glitchDuration: 0.5, shuffle: false, gifSpeed: 1, ...overrides });
}

type Event =
  | { type: 'reset' }
  | { type: 'spawn'; index: number; stepTime: number; layersBefore: number }
  | { type: 'step'; index: number; stepTime: number; frameIdx: number; frameChanged: boolean }
  | { type: 'release'; index: number }
  | { type: 'bake'; index: number; stepTime: number };

function recorder() {
  const events: Event[] = [];
  let timeline: GlitchTimeline<number> | null = null;
  const hooks: TimelineHooks<number> = {
    reset: () => events.push({ type: 'reset' }),
    spawn: (layer, stepTime) => {
      events.push({ type: 'spawn', index: layer.spec.index, stepTime, layersBefore: timeline!.layers.length });
      return layer.spec.index;
    },
    step: (layer, stepTime, frameIdx, frameChanged) =>
      events.push({ type: 'step', index: layer.spec.index, stepTime, frameIdx, frameChanged }),
    release: layer => events.push({ type: 'release', index: layer.spec.index }),
    bake: (layer, stepTime) => events.push({ type: 'bake', index: layer.spec.index, stepTime })
  };
  return {
    events,
    hooks,
    attach: (t: GlitchTimeline<number>) => { timeline = t; return t; },
    of: <T extends Event['type']>(type: T) => events.filter((e): e is Extract<Event, { type: T }> => e.type === type)
  };
}

describe('getFrameIndex and glitchProgress', () => {
  it('maps local time to the looping GIF frame', () => {
    const gif = asset('a', [100, 200, 100]).gifData;
    expect([0, 0.099, 0.1, 0.299, 0.3, 0.4, 0.45].map(t => getFrameIndex(gif, t))).toEqual([0, 0, 1, 1, 2, 0, 0]);
    expect(getFrameIndex(gif, -0.05)).toBe(2);
  });

  it('clamps progress to [0, 1] over the glitch duration', () => {
    const cfg = config({ glitchDuration: 2 });
    const spec = { spawnTime: 1 } as TimelineLayer<number>['spec'];
    expect([0.5, 1, 2, 3, 9].map(t => glitchProgress(spec, t, cfg))).toEqual([0, 0, 0.5, 1, 1]);
  });
});

describe('GlitchTimeline (export)', () => {
  it('starts with a settled base layer and spawns glitching layers on the interval', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>());
    tl.advance(0, [asset('a')], config(), design, rec.hooks);
    expect(tl.layers).toHaveLength(1);
    expect(tl.layers[0].settled).toBe(true);
    expect(rec.of('spawn')).toHaveLength(0);

    tl.advance(2.2, [asset('a')], config(), design, rec.hooks);
    expect(rec.of('spawn').map(e => [e.index, e.stepTime])).toEqual([[1, 1], [2, 2]]);
    expect(tl.layers.map(l => l.spec.index)).toEqual([0, 1, 2]);
  });

  it('captures the scene for a spawn before the new layer joins and before that step advances layers', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>());
    const assets = [asset('a')];
    tl.advance(3, assets, config({ spawnInterval: 0.4, glitchDuration: 1 }), design, rec.hooks);
    const spawnAt = rec.events.findIndex(e => e.type === 'spawn' && e.index === 2);
    const spawn = rec.events[spawnAt] as Extract<Event, { type: 'spawn' }>;
    expect(spawn.layersBefore).toBe(2);
    // Layer 1 is still glitching at layer 2's spawn; its step for that tick comes after the spawn.
    const sameTickSteps = rec.events
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e.type === 'step' && e.stepTime === spawn.stepTime);
    expect(sameTickSteps.length).toBeGreaterThan(0);
    expect(sameTickSteps.every(({ i }) => i > spawnAt)).toBe(true);
  });

  it('settles a layer after the glitch duration and releases it exactly once', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>());
    tl.advance(1.8, [asset('a')], config({ glitchDuration: 0.5 }), design, rec.hooks);
    expect(rec.of('release')).toEqual([{ type: 'release', index: 1 }]);
    const layer1 = tl.layers.find(l => l.spec.index === 1)!;
    expect(layer1.settled).toBe(true);
    expect(layer1.resource).toBeNull();
    const stepTimes = rec.of('step').filter(e => e.index === 1).map(e => e.stepTime);
    expect(Math.min(...stepTimes)).toBe(1);
    expect(Math.max(...stepTimes)).toBeLessThan(1.5);
  });

  it('flags frame changes only when the GIF frame index changes', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>());
    tl.advance(1.9, [asset('a', [100, 100])], config({ glitchDuration: 1 }), design, rec.hooks);
    const steps = rec.of('step').filter(e => e.index === 1);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i].frameChanged).toBe(steps[i].frameIdx !== steps[i - 1].frameIdx);
    }
    expect(steps.some(s => s.frameChanged)).toBe(true);
    expect(steps.some(s => !s.frameChanged)).toBe(true);
  });

  it('restarts on any config change and on a backward seek', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>());
    const assets = [asset('a')];
    tl.advance(2.2, assets, config(), design, rec.hooks);
    const resetsBefore = rec.of('reset').length;

    tl.advance(2.3, assets, config({ corruption: 0.9 }), design, rec.hooks);
    expect(rec.of('reset').length).toBe(resetsBefore + 1);
    expect(tl.step).toBe(Math.floor(2.3 * SIM_FPS + 1e-6));

    tl.advance(0.5, assets, config({ corruption: 0.9 }), design, rec.hooks);
    expect(rec.of('reset').length).toBe(resetsBefore + 2);
    expect(tl.layers.map(l => l.spec.index)).toEqual([0]);
  });

  it('produces the same layer sequence for the same inputs', () => {
    const run = () => {
      const rec = recorder();
      const tl = rec.attach(new GlitchTimeline<number>());
      tl.advance(12, [asset('a'), asset('b'), asset('c')], config({ shuffle: true, seed: 77, rotation: 20 }), design, rec.hooks);
      return { events: rec.events, specs: tl.layers.map(l => ({ ...l.spec, asset: l.spec.asset.id })) };
    };
    expect(run()).toEqual(run());
  });

  it('bakes the oldest settled layers first, bounding the live layer count', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>());
    tl.advance(10, [asset('a')], config({ spawnInterval: 0.25, glitchDuration: 0.2 }), design, rec.hooks);
    const baked = rec.of('bake').map(e => e.index);
    expect(baked.length).toBeGreaterThan(0);
    expect(baked).toEqual([...baked].sort((a, b) => a - b));
    expect(baked[0]).toBe(0);
    expect(tl.layers.length).toBeLessThanOrEqual(MAX_ACTIVE_LAYERS + 1);
    expect(tl.layers[0].spec.index).toBe(baked.at(-1)! + 1);
  });

  it('takes a per-renderer bake cap without changing which layers spawn or when', () => {
    const cfg = config({ spawnInterval: 0.25, glitchDuration: 0.2 });
    const run = (cap?: number) => {
      const rec = recorder();
      const tl = rec.attach(new GlitchTimeline<number>(false, cap));
      tl.advance(10, [asset('a'), asset('b')], cfg, design, rec.hooks);
      return { tl, spawned: rec.of('spawn').map(e => e.index), baked: rec.of('bake').length };
    };
    const small = run();
    const large = run(40);
    expect(large.spawned).toEqual(small.spawned);
    expect(large.tl.layers.length).toBeGreaterThan(MAX_ACTIVE_LAYERS + 1);
    expect(large.tl.layers.length).toBeLessThanOrEqual(41);
    expect(large.baked).toBeLessThan(small.baked);
  });
});

describe('GlitchTimeline (live)', () => {
  it('starts its clock when it first runs', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>(true));
    const assets = [asset('a')];
    expect(tl.advance(100, assets, config(), design, rec.hooks)).toBe(0);
    expect(tl.layers).toHaveLength(1);
    // Advance frame by frame, as the render loop does; single jumps over the catch-up cap skip time.
    let simT = 0;
    for (let t = 100; t <= 101.5 + 1e-9; t += 1 / 60) simT = tl.advance(t, assets, config(), design, rec.hooks);
    expect(simT).toBeCloseTo(1.5);
    expect(tl.layers).toHaveLength(2);
  });

  it('caps catch-up per frame instead of replaying the gap', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>(true));
    const assets = [asset('a')];
    tl.advance(10, assets, config(), design, rec.hooks);
    const before = tl.step;
    tl.advance(300, assets, config(), design, rec.hooks);
    expect(tl.layers.length).toBeGreaterThan(0);
    expect(tl.step - before).toBe(MAX_LIVE_CATCHUP_STEPS);
  });

  it('applies config edits without restarting, and an interval edit causes no spawn burst', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>(true));
    const assets = [asset('a')];
    tl.advance(0, assets, config({ spawnInterval: 3 }), design, rec.hooks);
    tl.advance(5, assets, config({ spawnInterval: 3 }), design, rec.hooks);
    const resets = rec.of('reset').length;
    const layers = tl.layers.length;

    tl.advance(5.1, assets, config({ spawnInterval: 0.2, corruption: 1 }), design, rec.hooks);
    expect(rec.of('reset').length).toBe(resets);
    expect(tl.layers.length - layers).toBeLessThanOrEqual(1);
  });

  it('drops only layers whose GIF was removed, and keeps going when GIFs are added', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>(true));
    const a = asset('a');
    const b = asset('b');
    tl.advance(0, [a, b], config({ glitchDuration: 3 }), design, rec.hooks);
    tl.advance(4.2, [a, b], config({ glitchDuration: 3 }), design, rec.hooks);
    const resets = rec.of('reset').length;
    const removedGlitching = tl.layers.filter(l => l.spec.asset === b && l.resource !== null).map(l => l.spec.index);

    tl.advance(4.25, [a], config({ glitchDuration: 3 }), design, rec.hooks);
    expect(rec.of('reset').length).toBe(resets);
    expect(tl.layers.every(l => l.spec.asset === a)).toBe(true);
    expect(rec.of('release').map(e => e.index)).toEqual(expect.arrayContaining(removedGlitching));

    tl.advance(4.3, [a, asset('c')], config({ glitchDuration: 3 }), design, rec.hooks);
    expect(rec.of('reset').length).toBe(resets);
  });

  it('restarts from the moment GIFs are loaded into an empty library', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>(true));
    tl.advance(0, [], config(), design, rec.hooks);
    expect(tl.advance(50, [asset('a')], config(), design, rec.hooks)).toBe(0);
    expect(tl.layers.map(l => l.spec.index)).toEqual([0]);
  });

  it('restarts when the canvas aspect changes', () => {
    const rec = recorder();
    const tl = rec.attach(new GlitchTimeline<number>(true));
    const assets = [asset('a')];
    tl.advance(0, assets, config(), design, rec.hooks);
    tl.advance(0.4, assets, config(), design, rec.hooks);
    expect(tl.advance(0.5, assets, config(), { width: 1920, height: 1080 }, rec.hooks)).toBe(0);
    expect(tl.layers).toHaveLength(1);
  });
});
