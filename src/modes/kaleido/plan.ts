import { DESIGN_SHORT_SIDE } from '../../lib/canvasSize';
import { getGifFrameIndexAtTime } from '../../lib/gifUtils';
import { applySpiral, radialCopy } from './geometry';
import { type KaleidoAsset, createPrng, hashInt, type KaleidoConfig } from './model';

/**
 * The pure per-step plan of the feedback kaleidoscope. Every structural
 * decision — which GIF stamps where, at what scale and rotation, and what
 * affine transform the previous output receives — is a pure function of
 * `(config, step)` here, never of renderer or GPU state. Both renderers
 * execute the same steps; only per-pixel feedback accumulation may differ
 * (see docs/architecture/kaleido-feedback.md).
 *
 * Stamps are in design coordinates (center origin, y-down); sizes derive from
 * the design short side (always 1080), so they do not depend on the aspect
 * preset.
 */

/** Feedback advances in fixed 30 Hz simulation steps, like GIF Glitch. */
export const KALEIDO_SIM_FPS = 30;

/** Concurrent drift sources a step will consider, oldest dropped first. */
export const MAX_ACTIVE_SOURCES = 24;

const TWO_PI = Math.PI * 2;

/** One spawned source: a seeded identity, stamped every step of its life. */
export interface KaleidoSourceSpawn {
  spawnIndex: number;
  /** Library index before wrapping; resolve against the live asset count. */
  assetIndex: number;
  bornStep: number;
  /** Exclusive; `Infinity` for the persistent center source. */
  diesStep: number;
  baseX: number;
  baseY: number;
  /** Outward drift angle (radians) and speed (design units per second). */
  driftAngle: number;
  driftSpeed: number;
  /** Stamp height in design units. */
  scale: number;
  /** Stamp rotation in radians. */
  rotation: number;
  /** Phase offset into the GIF, 0..1. */
  phase: number;
  /** Angular wobble around the drift path (radians, rad/s). */
  wobble: number;
  wobbleSpeed: number;
}

export function sourceSpawn(config: KaleidoConfig, spawnIndex: number): KaleidoSourceSpawn {
  const rand = createPrng(hashInt(config.seed, spawnIndex, 0x6b6c));
  if (config.sourceMode === 'center') {
    return {
      spawnIndex,
      assetIndex: 0,
      bornStep: 0,
      diesStep: Infinity,
      baseX: 0,
      baseY: 0,
      driftAngle: 0,
      driftSpeed: 0,
      scale: config.sourceScale * DESIGN_SHORT_SIDE,
      rotation: 0,
      phase: rand(),
      wobble: 0,
      wobbleSpeed: 0
    };
  }
  const bornStep = Math.round(spawnIndex * config.stampInterval * KALEIDO_SIM_FPS);
  const lifeSteps = Math.round(config.sourceLife * KALEIDO_SIM_FPS);
  const baseAngle = rand() * TWO_PI;
  const birthRadius = rand() * 0.25 * DESIGN_SHORT_SIDE;
  return {
    spawnIndex,
    // The wrapped library index is resolved per step in resolveKaleidoStamps.
    assetIndex: spawnIndex,
    bornStep,
    diesStep: bornStep + lifeSteps,
    baseX: Math.cos(baseAngle) * birthRadius,
    baseY: Math.sin(baseAngle) * birthRadius,
    driftAngle: baseAngle,
    driftSpeed: config.drift,
    scale: config.sourceScale * DESIGN_SHORT_SIDE * (1 + config.scaleVariation * (rand() * 2 - 1)),
    rotation: (rand() * 2 - 1) * Math.PI,
    phase: rand(),
    wobble: 0.6 * (0.5 + rand()),
    wobbleSpeed: 0.3 + rand() * 0.7
  };
}

/** Which library source a spawn draws from, wrapped to the current library. */
function assetIndexFor(config: KaleidoConfig, spawnIndex: number, assetCount: number): number {
  if (config.shuffle) {
    const rand = createPrng(hashInt(config.seed, spawnIndex, 0x61c));
    return Math.floor(rand() * assetCount);
  }
  return ((spawnIndex % assetCount) + assetCount) % assetCount;
}

/** Spawns alive at `step`, oldest dropped first beyond `MAX_ACTIVE_SOURCES`. */
export function activeSources(config: KaleidoConfig, step: number): KaleidoSourceSpawn[] {
  if (config.sourceMode === 'center') return [sourceSpawn(config, 0)];
  const stepsPerStamp = Math.max(1, Math.round(config.stampInterval * KALEIDO_SIM_FPS));
  const lastSpawn = Math.floor(step / stepsPerStamp);
  const lifeSteps = Math.round(config.sourceLife * KALEIDO_SIM_FPS);
  const span = Math.ceil(lifeSteps / stepsPerStamp) + 1;
  const firstSpawn = Math.max(0, lastSpawn - span);
  const alive: KaleidoSourceSpawn[] = [];
  for (let i = lastSpawn; i >= firstSpawn && alive.length < MAX_ACTIVE_SOURCES; i--) {
    const spawn = sourceSpawn(config, i);
    if (spawn.bornStep <= step && step < spawn.diesStep) alive.push(spawn);
  }
  return alive;
}

export interface KaleidoStamp {
  frameIndex: number;
  aspect: number;
  spawnIndex: number;
  /** Wrapped library index, valid for the asset count passed in. */
  assetIndex: number;
  x: number;
  y: number;
  /** Stamp height in design units. */
  scale: number;
  /** Radians. */
  rotation: number;
  alpha: number;
  /** Phase offset into the GIF, 0..1. */
  phase: number;
}

function sample(asset: KaleidoAsset, config: KaleidoConfig, time: number, phase: number) {
  const gif = asset.gifData;
  const aspect = (gif?.width ?? asset.width ?? 1) / Math.max(1, gif?.height ?? asset.height ?? 1);
  const frameIndex = gif
    ? getGifFrameIndexAtTime(gif, time * config.gifSpeed + phase * gif.totalDurationMs / 1000)
    : -1;
  return { aspect, frameIndex, phase };
}

/** A seeded permutation per library pass. */
function bloomIndex(config: KaleidoConfig, generation: number, count: number): number {
  const slot = generation % count;
  if (!config.shuffle || count < 2) return slot;
  const pass = Math.floor(generation / count);
  const random = createPrng(hashInt(config.seed, count === 2 ? 0 : pass, 0xb100));
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  // Fisher-Yates picks the last item on its first draw. Reconstruct just
  // that draw to avoid consecutive repeats without replaying earlier passes.
  if (count > 2 && pass > 0) {
    const previousLast = Math.floor(createPrng(hashInt(config.seed, pass - 1, 0xb100))() * count);
    if (order[0] === previousLast) [order[0], order[1]] = [order[1], order[0]];
  }
  return order[slot];
}

function infiniteBloom(config: KaleidoConfig, assets: readonly KaleidoAsset[], step: number): KaleidoStamp[] {
  const interval = Math.max(1, Math.round(config.generationInterval * KALEIDO_SIM_FPS));
  const newest = Math.floor(step / interval);
  const time = step / KALEIDO_SIM_FPS;
  const stamps: KaleidoStamp[] = [];
  for (let i = Math.max(0, newest - config.generations + 1); i <= newest; i++) {
    const ageSteps = step - i * interval;
    const radius = config.innerRadius * DESIGN_SHORT_SIDE + config.hybridDrift * ageSteps / KALEIDO_SIM_FPS;
    const assetIndex = bloomIndex(config, i, assets.length);
    const phase = createPrng(hashInt(config.seed, i, 0x6b6c))();
    const source = sample(assets[assetIndex], config, time, phase);
    const spacing = 2 * radius * Math.sin(Math.PI / config.copies);
    const requested = config.hybridScale * DESIGN_SHORT_SIDE;
    const scale = config.fit ? Math.min(requested, 0.95 * spacing / Math.hypot(1, source.aspect)) : requested;
    const remaining = config.generations * interval - ageSteps;
    // Start the first ring immediately. Ease subsequent arrivals over 0.2 s
    // and release the oldest over 0.4 s, shortening both for rapid cycles.
    const arrival = i === 0 ? 1 : (ageSteps + 1) / Math.min(6, interval / 3);
    const alpha = config.sourceOpacity * Math.min(1, arrival, remaining / Math.min(12, interval / 3));
    for (let copy = 0; copy < config.copies; copy++) {
      stamps.push({
        ...source, ...radialCopy(config, radius, copy, time), spawnIndex: i, assetIndex, scale, alpha
      });
    }
  }
  return stamps;
}

/** Stamps to composite for one simulation step. */
export function resolveKaleidoStamps(config: KaleidoConfig, assets: readonly KaleidoAsset[], step: number): KaleidoStamp[] {
  const assetCount = assets.length;
  if (!assetCount) return [];
  const time = step / KALEIDO_SIM_FPS;
  if (config.stampSymmetry === 'hybrid') return infiniteBloom(config, assets, step);
  return activeSources(config, step).map(spawn => {
    const elapsed = (step - spawn.bornStep) / KALEIDO_SIM_FPS;
    const angle = spawn.driftAngle + spawn.wobble * Math.sin(elapsed * spawn.wobbleSpeed + spawn.phase * TWO_PI);
    const radius = spawn.driftSpeed * elapsed;
    const wrappedIndex = config.sourceMode === 'center'
      ? 0
      : assetIndexFor(config, spawn.spawnIndex, assetCount);
    return {
      spawnIndex: spawn.spawnIndex,
      assetIndex: wrappedIndex,
      ...applySpiral(config, spawn.baseX + Math.cos(angle) * radius, spawn.baseY + Math.sin(angle) * radius),
      scale: spawn.scale,
      rotation: spawn.rotation,
      alpha: config.sourceOpacity,
      ...sample(assets[wrappedIndex], config, time, spawn.phase)
    };
  });
}

/** Affine transform + decay the previous output receives in one step. */
export interface KaleidoFeedbackTransform {
  /** Multiplicative zoom for this step (per-second bloom^(1/fps), modulated). */
  zoom: number;
  /** Radians for this step. */
  rotation: number;
  /** Design units for this step. */
  offsetX: number;
  offsetY: number;
  /** Center of the zoom and rotation, design units from the frame center. */
  centerX: number;
  centerY: number;
  /** Multiplicative brightness kept for this step (trail^(1/fps)). */
  trail: number;
}

export type KaleidoOscillatorChannel = 'bloom' | 'swirl' | 'orbitX' | 'orbitY';

const OSCILLATOR_CHANNEL: Record<KaleidoOscillatorChannel, number> = { bloom: 1, swirl: 2, orbitX: 3, orbitY: 4 };

/**
 * A seeded oscillator in [-1, 1]: a sine with a seeded phase, mixed by
 * `motionWander` with a seeded 2nd or 3rd harmonic. Both terms complete whole
 * cycles every `period` seconds, so the value repeats exactly — an export
 * whose duration is a multiple of the period loops its motion. Pure in
 * `(config.seed, channel, t)`, like every other structural decision.
 */
export function kaleidoOscillator(
  config: KaleidoConfig,
  channel: KaleidoOscillatorChannel,
  t: number,
  period: number
): number {
  const rand = createPrng(hashInt(config.seed, OSCILLATOR_CHANNEL[channel], 0x05c1));
  const phase = rand();
  const harmonic = rand() < 0.5 ? 2 : 3;
  const harmonicPhase = rand();
  const cycles = t / period;
  const w = config.motionWander;
  return (1 - w) * Math.sin(TWO_PI * (cycles + phase)) + w * Math.sin(TWO_PI * (harmonic * cycles + harmonicPhase));
}

/** The feedback transform of one step; the oscillators read the step's time. */
export function resolveKaleidoFeedback(config: KaleidoConfig, step = 0): KaleidoFeedbackTransform {
  const dt = 1 / KALEIDO_SIM_FPS;
  const t = step * dt;
  const DEG = Math.PI / 180;
  const logBloom = Math.log(config.bloom)
    + (config.bloomSwing > 0 ? config.bloomSwing * kaleidoOscillator(config, 'bloom', t, config.bloomPeriod) : 0);
  const swirl = config.swirl
    + (config.swirlSwing > 0 ? config.swirlSwing * kaleidoOscillator(config, 'swirl', t, config.swirlPeriod) : 0);
  const orbit = config.orbitRadius;
  return {
    zoom: Math.exp(logBloom * dt),
    rotation: swirl * DEG * dt,
    offsetX: config.driftX * dt,
    offsetY: config.driftY * dt,
    centerX: orbit > 0 ? orbit * kaleidoOscillator(config, 'orbitX', t, config.orbitPeriod) : 0,
    centerY: orbit > 0 ? orbit * kaleidoOscillator(config, 'orbitY', t, config.orbitPeriod) : 0,
    trail: Math.pow(config.trail, dt)
  };
}

export interface KaleidoStepPlan {
  /** Absolute time of the step, in seconds from the replay session's origin. */
  time: number;
  stamps: KaleidoStamp[];
  feedback: KaleidoFeedbackTransform;
}

/** The full plan for one simulation step; the only thing renderers execute. */
export function resolveKaleidoStep(config: KaleidoConfig, assets: readonly KaleidoAsset[], step: number): KaleidoStepPlan {
  return {
    time: step / KALEIDO_SIM_FPS,
    stamps: resolveKaleidoStamps(config, assets, step),
    feedback: resolveKaleidoFeedback(config, step)
  };
}
