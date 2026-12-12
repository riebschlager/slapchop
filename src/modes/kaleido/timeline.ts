import type { CanvasSize } from '../../lib/canvasSize';
import type { KaleidoConfig } from './model';
import { KALEIDO_SIM_FPS } from './plan';

/**
 * Replay session for the feedback kaleidoscope. Frame N of this mode depends
 * on frame N-1, so rendering `t` means deterministically advancing the same
 * sequence of simulation steps from the session's origin — the replay-session
 * contract from docs/features/kaleidoscope-plan.md. This class owns the pure
 * stepping policy; the pixel state of the feedback field stays in the
 * renderer, which implements the hooks below.
 *
 * Export sessions (`live = false`) anchor step 0 at timeline time 0 and reset
 * on any config or frame change, so exported frames are a function of
 * `(time, document state)`. Live sessions start their clock when they start
 * and apply config edits to the running field, because replaying from 0 on
 * every slider tick would stall the UI — the same split as GlitchTimeline.
 *
 * Checkpoints (the bounded-replay mitigation from the plan) are a renderer
 * concern: the session only decides *when* to store one and asks the renderer
 * to restore the newest checkpoint at or before a backward seek.
 */

/** Store a checkpoint every 5 s of simulated feedback (150 steps). */
export const CHECKPOINT_EVERY_STEPS = 150;

/** Bounded checkpoint budget per renderer session (20 s of coverage). */
export const MAX_CHECKPOINTS = 4;

/** Live sessions never execute more than this many steps in one frame. */
export const MAX_LIVE_CATCHUP_STEPS = 15;

export const isCheckpointStep = (step: number): boolean => step > 0 && step % CHECKPOINT_EVERY_STEPS === 0;

export interface KaleidoSessionHooks {
  /** Clear the feedback field and any stored checkpoints. */
  reset(): void;
  /**
   * Restore the newest stored checkpoint at or before `targetStep`, returning
   * the step restored to, or -1 when no checkpoint applies.
   */
  restoreCheckpoint(targetStep: number): number;
  /** Execute one simulation step (composite stamps, transform the feedback). */
  step(step: number, time: number): void;
  /** Store a reusable checkpoint of the field after `step` finished. */
  checkpoint(step: number): void;
}

export class KaleidoSession {
  private origin = 0;
  private currentStep = -1;
  private structureKey = '';

  constructor(private readonly live = false) {}

  /** Simulation time for a timeline time, after the last `advance`. */
  simTime(t: number): number {
    return Math.max(0, Math.max(0, t) - this.origin);
  }

  /** Last executed step, or -1 before the first. */
  get step(): number {
    return this.currentStep;
  }

  /** Restart from an empty field. Live sessions start their clock at `t`. */
  reset(t: number, hooks: KaleidoSessionHooks): void {
    this.currentStep = -1;
    this.origin = this.live ? Math.max(0, t) : 0;
    hooks.reset();
  }

  /**
   * Bring the field up to timeline time `t`. Returns the simulation time to
   * composite at, after all steps up to and including the target have run.
   */
  advance(t: number, config: KaleidoConfig, design: CanvasSize, hooks: KaleidoSessionHooks): number {
    const clampedT = Math.max(0, t);

    const structureKey = this.live
      ? `${design.width}x${design.height}|${config.stampSymmetry}`
      : `${design.width}x${design.height}|${JSON.stringify(config)}`;
    if (structureKey !== this.structureKey) {
      this.structureKey = structureKey;
      this.reset(clampedT, hooks);
    }

    const targetStep = Math.floor((clampedT - this.origin) * KALEIDO_SIM_FPS + 1e-6);
    if (targetStep < this.currentStep) {
      // Backward seek: resume from the newest applicable checkpoint, else
      // replay the whole field from empty.
      const restored = hooks.restoreCheckpoint(targetStep);
      this.currentStep = restored >= 0 ? restored : -1;
      if (restored < 0) hooks.reset();
    }
    if (this.live && targetStep - this.currentStep > MAX_LIVE_CATCHUP_STEPS) {
      // Skip ahead without executing the missed steps: the live field jumps
      // forward rather than stalling the frame. Export never takes this path,
      // so exports always execute every step in order.
      this.currentStep = targetStep - MAX_LIVE_CATCHUP_STEPS;
    }
    for (let step = this.currentStep + 1; step <= targetStep; step++) {
      hooks.step(step, step / KALEIDO_SIM_FPS);
      if (isCheckpointStep(step)) hooks.checkpoint(step);
      this.currentStep = step;
    }
    return this.simTime(clampedT);
  }
}
