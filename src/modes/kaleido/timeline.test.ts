import { describe, expect, it } from 'vitest';
import { DEFAULT_KALEIDO } from './model';
import {
  CHECKPOINT_EVERY_STEPS,
  isCheckpointStep,
  KaleidoSession,
  MAX_LIVE_CATCHUP_STEPS,
  type KaleidoSessionHooks
} from './timeline';

/** Counting hooks that simulate a renderer's feedback field. */
function recordingHooks() {
  const executed: number[] = [];
  const checkpoints: number[] = [];
  const hooks: KaleidoSessionHooks & { executed: number[]; checkpoints: number[] } = {
    executed,
    checkpoints,
    reset() { executed.length = 0; checkpoints.length = 0; },
    restoreCheckpoint(target) {
      const candidates = checkpoints.filter(step => step <= target);
      if (!candidates.length) return -1;
      executed.length = 0;
      return candidates[candidates.length - 1];
    },
    step(step) { executed.push(step); },
    checkpoint(step) { checkpoints.push(step); }
  };
  return hooks;
}

const DESIGN = { width: 1080, height: 1920 };

describe('KaleidoSession (export mode)', () => {
  it('executes every step in order from time 0', () => {
    const session = new KaleidoSession(false);
    const hooks = recordingHooks();
    session.advance(0.5, DEFAULT_KALEIDO, DESIGN, hooks);
    expect(hooks.executed).toEqual(Array.from({ length: 16 }, (_, i) => i));
    expect(session.step).toBe(15);
  });

  it('advances incrementally without repeating steps', () => {
    const session = new KaleidoSession(false);
    const hooks = recordingHooks();
    session.advance(1, DEFAULT_KALEIDO, DESIGN, hooks);
    const before = hooks.executed.length;
    session.advance(2, DEFAULT_KALEIDO, DESIGN, hooks);
    expect(hooks.executed.slice(before)).toEqual(Array.from({ length: 30 }, (_, i) => i + 31));
  });

  it('stores checkpoints every CHECKPOINT_EVERY_STEPS', () => {
    const session = new KaleidoSession(false);
    const hooks = recordingHooks();
    session.advance(6, DEFAULT_KALEIDO, DESIGN, hooks);
    expect(hooks.checkpoints).toEqual([CHECKPOINT_EVERY_STEPS]);
    expect(isCheckpointStep(CHECKPOINT_EVERY_STEPS)).toBe(true);
    expect(isCheckpointStep(CHECKPOINT_EVERY_STEPS + 1)).toBe(false);
  });

  it('rewinds to the newest checkpoint on a backward seek', () => {
    const session = new KaleidoSession(false);
    const hooks = recordingHooks();
    session.advance(6, DEFAULT_KALEIDO, DESIGN, hooks);
    const executedBefore = hooks.executed.length;
    session.advance(5.6, DEFAULT_KALEIDO, DESIGN, hooks);
    // Resumed from the checkpoint at step 150 (= 5 s), executing 151..168.
    expect(hooks.executed[0]).toBe(CHECKPOINT_EVERY_STEPS + 1);
    expect(hooks.executed).toHaveLength(18);
    expect(executedBefore).toBeGreaterThan(hooks.executed.length);
  });

  it('replays from empty when no checkpoint covers the seek', () => {
    const session = new KaleidoSession(false);
    const hooks = recordingHooks();
    session.advance(1, DEFAULT_KALEIDO, DESIGN, hooks);
    session.advance(0.2, DEFAULT_KALEIDO, DESIGN, hooks);
    expect(hooks.executed[0]).toBe(0);
    expect(hooks.executed).toHaveLength(7);
  });

  it('resets when the config changes so frames stay a function of (time, document)', () => {
    const session = new KaleidoSession(false);
    const hooks = recordingHooks();
    session.advance(2, DEFAULT_KALEIDO, DESIGN, hooks);
    session.advance(2.1, { ...DEFAULT_KALEIDO, bloom: 1.2 }, DESIGN, hooks);
    expect(hooks.executed[0]).toBe(0);
    expect(hooks.executed).toHaveLength(Math.round(2.1 * 30) + 1);
  });

  it('resets when the design frame changes', () => {
    const session = new KaleidoSession(false);
    const hooks = recordingHooks();
    session.advance(1, DEFAULT_KALEIDO, DESIGN, hooks);
    session.advance(1.1, DEFAULT_KALEIDO, { width: 1080, height: 1080 }, hooks);
    expect(hooks.executed[0]).toBe(0);
  });

  it('simTime maps timeline time into the anchored clock', () => {
    const session = new KaleidoSession(false);
    const hooks = recordingHooks();
    expect(session.advance(3, DEFAULT_KALEIDO, DESIGN, hooks)).toBeCloseTo(3);
    expect(session.simTime(3.5)).toBeCloseTo(3.5);
  });
});

describe('KaleidoSession (live mode)', () => {
  it('starts its clock at the first time it sees', () => {
    const session = new KaleidoSession(true);
    const hooks = recordingHooks();
    session.advance(10, DEFAULT_KALEIDO, DESIGN, hooks);
    expect(hooks.executed[0]).toBe(0);
    expect(session.simTime(10.5)).toBeCloseTo(0.5);
  });

  it('applies config edits without resetting the field', () => {
    const session = new KaleidoSession(true);
    const hooks = recordingHooks();
    session.advance(1, DEFAULT_KALEIDO, DESIGN, hooks);
    const before = hooks.executed.length;
    session.advance(1.2, { ...DEFAULT_KALEIDO, bloom: 1.4 }, DESIGN, hooks);
    expect(hooks.executed).toHaveLength(before + 6);
    expect(hooks.executed[0]).toBe(0); // field never cleared
  });

  it('skips ahead instead of stalling after a long gap', () => {
    const session = new KaleidoSession(true);
    const hooks = recordingHooks();
    session.advance(1, DEFAULT_KALEIDO, DESIGN, hooks);
    hooks.executed.length = 0;
    session.advance(1 + 10, DEFAULT_KALEIDO, DESIGN, hooks); // 300 steps ahead
    expect(hooks.executed).toHaveLength(MAX_LIVE_CATCHUP_STEPS);
  });
});

it('discards live checkpoints on a symmetry switch but keeps Hybrid scrubs running', () => {
  const session = new KaleidoSession(true);
  const hooks = recordingHooks();
  session.advance(1, DEFAULT_KALEIDO, DESIGN, hooks);
  session.advance(6, DEFAULT_KALEIDO, DESIGN, hooks);
  expect(hooks.checkpoints).toEqual([150]);
  const hybrid = { ...DEFAULT_KALEIDO, stampSymmetry: 'hybrid' as const };
  session.advance(7, hybrid, DESIGN, hooks);
  expect(hooks.checkpoints).toEqual([]);
  expect(hooks.executed).toEqual([0]);
  session.advance(7.1, { ...hybrid, copies: 9 }, DESIGN, hooks);
  expect(hooks.executed).toEqual([0, 1, 2, 3]);
});
