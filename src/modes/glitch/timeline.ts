import type { CanvasSize } from '../../lib/canvasSize';
import type { GifData } from '../../types';
import { GlitchAsset, GlitchConfig, GlitchLayerSpec, resolveGlitchLayer } from './model';

/** Fixed simulation rate; feedback evolves per step, independent of display rate. */
export const SIM_FPS = 30;
/** Live layers beyond this are baked (oldest first) once settled. */
export const MAX_ACTIVE_LAYERS = 14;
/**
 * Live preview never replays more than this many simulation steps in one
 * frame; a stall or long frame skips simulated time instead of freezing the UI.
 */
export const MAX_LIVE_CATCHUP_STEPS = 15;

export interface TimelineLayer<R> {
  spec: GlitchLayerSpec;
  settled: boolean;
  /** GIF frame at the previous step; motion applies once per frame change, like a P-frame. */
  lastFrameIdx: number;
  /** Renderer-owned state for a glitching layer (e.g. its feedback image); null once settled. */
  resource: R | null;
}

/**
 * Renderer callbacks, invoked in simulation order. Within one step: spawns
 * (each capturing the scene before the new layer joins and before any layer
 * steps), then steps or settles for every glitching layer, then bakes.
 */
export interface TimelineHooks<R> {
  /** The simulation restarted; clear the baked image. Every resource has already been released. */
  reset(): void;
  /** Capture the current scene for a newly spawned glitching layer, which is not yet in `layers`. */
  spawn(layer: TimelineLayer<R>, stepTime: number): R;
  /** Advance a glitching layer's feedback by one simulation step. */
  step(layer: TimelineLayer<R>, stepTime: number, frameIdx: number, frameChanged: boolean): void;
  /** Free a layer's resource: it settled, was dropped, or the simulation restarted. */
  release(layer: TimelineLayer<R>): void;
  /** Flatten a settled layer into the baked image at its frame for `stepTime`; it then leaves `layers`. */
  bake(layer: TimelineLayer<R>, stepTime: number): void;
}

export function getFrameIndex(gifData: GifData, localTimeSec: number): number {
  const frames = gifData.frames;
  if (frames.length <= 1 || gifData.totalDurationMs <= 0) return 0;
  const total = gifData.totalDurationMs;
  const ms = ((localTimeSec * 1000) % total + total) % total;
  for (let i = 0; i < frames.length; i++) {
    if (ms < frames[i].endTimeMs) return i;
  }
  return frames.length - 1;
}

/** Seconds into a layer's GIF at simulation time `simT`. */
export function layerLocalTime(spec: GlitchLayerSpec, simT: number, config: GlitchConfig): number {
  return Math.max(0, simT - spec.spawnTime) * config.gifSpeed + spec.phaseOffset;
}

/** Glitch-in progress of a layer in [0, 1]. */
export function glitchProgress(spec: GlitchLayerSpec, simT: number, config: GlitchConfig): number {
  const p = (simT - spec.spawnTime) / Math.max(0.05, config.glitchDuration);
  return p < 0 ? 0 : p > 1 ? 1 : p;
}

/**
 * Deterministic schedule and lifetime of GIF Glitch layers, shared by every
 * renderer so they agree on what spawns, when, where, and when it settles.
 *
 * Export timelines (`live = false`) anchor simulation time 0 at timeline 0 and
 * restart on any config change or backward seek, so frames are a function of
 * (time, document state). The live timeline starts its clock when it
 * (re)starts and applies config edits to the running collage, because
 * replaying an unbounded live timeline from 0 on every slider tick would
 * stall the UI.
 */
export class GlitchTimeline<R> {
  /** Active layers, bottom to top. Baked layers have left this list. */
  layers: TimelineLayer<R>[] = [];

  private origin = 0;
  private currentStep = -1;
  private nextSpawnIndex = 0;
  private nextSpawnTime = 0;
  private structureKey = '';
  private assetsRef: readonly GlitchAsset[] = [];

  /**
   * `maxActiveLayers` caps settled layers kept animating; older ones bake into
   * a still image. It is a per-renderer cost budget, not a shared decision:
   * which layers spawn, where and when stays identical across renderers.
   */
  constructor(
    private readonly live = false,
    private readonly maxActiveLayers = MAX_ACTIVE_LAYERS
  ) {}

  /** Simulation time for a timeline time, after the last `advance`. */
  simTime(t: number): number {
    return Math.max(0, Math.max(0, t) - this.origin);
  }

  /** Last simulated step, or -1 before the first. */
  get step(): number {
    return this.currentStep;
  }

  /** Restart from an empty scene. Live timelines start their clock at `t`. */
  reset(t: number, hooks: TimelineHooks<R>): void {
    for (const layer of this.layers) this.release(layer, hooks);
    this.layers = [];
    this.currentStep = -1;
    this.nextSpawnIndex = 0;
    this.nextSpawnTime = 0;
    this.origin = this.live ? Math.max(0, t) : 0;
    hooks.reset();
  }

  /** Bring the simulation up to timeline time `t`. Returns the simulation time to composite at. */
  advance(
    t: number,
    assets: readonly GlitchAsset[],
    config: GlitchConfig,
    design: CanvasSize,
    hooks: TimelineHooks<R>
  ): number {
    const clampedT = Math.max(0, t);

    const structureKey = this.live
      ? `${design.width}x${design.height}`
      : `${design.width}x${design.height}|${JSON.stringify(config)}`;
    if (structureKey !== this.structureKey) {
      this.structureKey = structureKey;
      this.reset(clampedT, hooks);
    }

    const assetsChanged =
      this.assetsRef.length !== assets.length ||
      assets.some((a, i) => a !== this.assetsRef[i]);
    if (assetsChanged) {
      const wasEmpty = this.assetsRef.length === 0;
      this.assetsRef = assets.slice();
      if (this.live && !wasEmpty && assets.length > 0) this.retainLayersFor(assets, hooks);
      else this.reset(clampedT, hooks);
    }

    if (assets.length > 0) {
      let targetStep = Math.floor((clampedT - this.origin) * SIM_FPS + 1e-6);
      if (targetStep < this.currentStep) {
        this.reset(clampedT, hooks);
        targetStep = Math.floor((clampedT - this.origin) * SIM_FPS + 1e-6);
      }
      if (this.live && targetStep - this.currentStep > MAX_LIVE_CATCHUP_STEPS) {
        const skipped = targetStep - this.currentStep - MAX_LIVE_CATCHUP_STEPS;
        this.origin += skipped / SIM_FPS;
        targetStep -= skipped;
      }
      this.advanceToStep(targetStep, assets, config, design, hooks);
    }

    return this.simTime(clampedT);
  }

  private release(layer: TimelineLayer<R>, hooks: TimelineHooks<R>): void {
    if (layer.resource === null) return;
    hooks.release(layer);
    layer.resource = null;
  }

  /** Live edits to the library keep the running collage, dropping only layers whose GIF was removed. */
  private retainLayersFor(assets: readonly GlitchAsset[], hooks: TimelineHooks<R>): void {
    const present = new Set(assets);
    this.layers = this.layers.filter(layer => {
      if (present.has(layer.spec.asset)) return true;
      this.release(layer, hooks);
      return false;
    });
  }

  private advanceToStep(
    targetStep: number,
    assets: readonly GlitchAsset[],
    config: GlitchConfig,
    design: CanvasSize,
    hooks: TimelineHooks<R>
  ): void {
    for (let step = this.currentStep + 1; step <= targetStep; step++) {
      const stepTime = step / SIM_FPS;

      // Spawn on a running schedule rather than index * interval, so a live
      // edit to the interval changes the cadence without a burst or a gap.
      while (this.nextSpawnTime <= stepTime + 1e-6) {
        const idx = this.nextSpawnIndex;
        const spawnTime = this.nextSpawnTime;
        this.nextSpawnIndex += 1;
        this.nextSpawnTime += config.spawnInterval;
        const resolved = resolveGlitchLayer(assets, config, idx, design);
        if (!resolved) continue;
        const spec = { ...resolved, spawnTime };

        // Layer 0 starts settled so frame 0 has an immediate base GIF.
        const layer: TimelineLayer<R> = {
          spec,
          settled: idx === 0,
          lastFrameIdx: getFrameIndex(spec.asset.gifData, spec.phaseOffset),
          resource: null
        };
        if (!layer.settled) layer.resource = hooks.spawn(layer, stepTime);
        this.layers.push(layer);
      }

      for (const layer of this.layers) {
        if (layer.settled) continue;
        if (stepTime >= layer.spec.spawnTime + config.glitchDuration) {
          layer.settled = true;
          this.release(layer, hooks);
        } else {
          const frameIdx = getFrameIndex(layer.spec.asset.gifData, layerLocalTime(layer.spec, stepTime, config));
          const frameChanged = frameIdx !== layer.lastFrameIdx;
          layer.lastFrameIdx = frameIdx;
          hooks.step(layer, stepTime, frameIdx, frameChanged);
        }
      }

      // Bake oldest settled layers to keep memory and draw calls bounded.
      while (this.layers.length > this.maxActiveLayers && this.layers[0].settled) {
        hooks.bake(this.layers.shift()!, stepTime);
      }

      this.currentStep = step;
    }
  }
}
