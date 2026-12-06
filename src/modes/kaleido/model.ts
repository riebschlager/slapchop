import type { GifData } from '../../types';

export interface KaleidoAsset {
  id: string;
  name: string;
  src: string;
  gifData?: GifData;
  width?: number;
  height?: number;
}

/** Fixed center stamp, or sources that wander out from the middle and respawn. */
export type KaleidoSourceMode = 'center' | 'drift';

export interface KaleidoConfig {
  // Symmetry
  /** Wedge count around the center. */
  segments: number;
  /** Mirror each wedge, halving the rendered unit cell (2N visible wedges). */
  mirror: boolean;
  /** Source rotation proportional to distance from the center, degrees. */
  spiral: number;
  /** Whole-mandala rotation, degrees per second. */
  spin: number;

  // Source staging
  sourceMode: KaleidoSourceMode;
  /** Seconds between drift-mode spawns. */
  stampInterval: number;
  /** Stamp size as a fraction of the frame short side (always 1080). */
  sourceScale: number;
  scaleVariation: number;
  /** Seconds a drift source keeps stamping. */
  sourceLife: number;
  /** Outward drift speed of a source, design units per second. */
  drift: number;
  /** Pick drift sources from the library at random instead of cycling it. */
  shuffle: boolean;
  gifSpeed: number;

  // Feedback: the per-step transform of the previous output
  /** Feedback zoom per second (1 = none, >1 blooms outward, <1 implodes). */
  bloom: number;
  /** Feedback rotation, degrees per second. */
  swirl: number;
  /** Feedback drift, design units per second. */
  driftX: number;
  driftY: number;
  /** Fraction of feedback brightness kept per second (1 = immortal trail). */
  trail: number;
  /** Alpha of new stamps over the accumulated field. */
  sourceOpacity: number;

  // Look
  backgroundColor: string;
  tintColor: string;
  /** Strength of the tint over the feedback trail. */
  tintStrength: number;
  /** Feedback desaturation. GPU reference; the 2D fallback is lesser here. */
  trailDesaturate: number;
  seed: number;
}

export const DEFAULT_KALEIDO: KaleidoConfig = {
  segments: 8,
  mirror: true,
  spiral: 0,
  spin: 6,
  sourceMode: 'center',
  stampInterval: 0.35,
  sourceScale: 0.34,
  scaleVariation: 0,
  sourceLife: 4,
  drift: 60,
  shuffle: false,
  gifSpeed: 1,
  bloom: 1.06,
  swirl: 4,
  driftX: 0,
  driftY: 0,
  trail: 0.82,
  sourceOpacity: 1,
  backgroundColor: '#05060a',
  tintColor: '#ffffff',
  tintStrength: 0,
  trailDesaturate: 0,
  seed: 1
};

const clamp = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

const isHexColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/** Validate this mode's persisted values before they reach the renderers. */
export function normalizeKaleido(input: Partial<KaleidoConfig> | null = {}): KaleidoConfig {
  const c = input ?? {};
  const sourceMode: KaleidoSourceMode = c.sourceMode === 'drift' ? 'drift' : 'center';
  return {
    segments: Math.round(clamp(c.segments, DEFAULT_KALEIDO.segments, 2, 32)),
    mirror: typeof c.mirror === 'boolean' ? c.mirror : DEFAULT_KALEIDO.mirror,
    spiral: clamp(c.spiral, DEFAULT_KALEIDO.spiral, -180, 180),
    spin: clamp(c.spin, DEFAULT_KALEIDO.spin, -180, 180),
    sourceMode,
    stampInterval: clamp(c.stampInterval, DEFAULT_KALEIDO.stampInterval, 0.05, 2),
    sourceScale: clamp(c.sourceScale, DEFAULT_KALEIDO.sourceScale, 0.05, 1.5),
    scaleVariation: clamp(c.scaleVariation, DEFAULT_KALEIDO.scaleVariation, 0, 1),
    sourceLife: clamp(c.sourceLife, DEFAULT_KALEIDO.sourceLife, 0.5, 10),
    drift: clamp(c.drift, DEFAULT_KALEIDO.drift, 0, 400),
    shuffle: typeof c.shuffle === 'boolean' ? c.shuffle : DEFAULT_KALEIDO.shuffle,
    gifSpeed: clamp(c.gifSpeed, DEFAULT_KALEIDO.gifSpeed, 0, 4),
    bloom: clamp(c.bloom, DEFAULT_KALEIDO.bloom, 0.5, 1.8),
    swirl: clamp(c.swirl, DEFAULT_KALEIDO.swirl, -180, 180),
    driftX: clamp(c.driftX, DEFAULT_KALEIDO.driftX, -400, 400),
    driftY: clamp(c.driftY, DEFAULT_KALEIDO.driftY, -400, 400),
    trail: clamp(c.trail, DEFAULT_KALEIDO.trail, 0, 1),
    sourceOpacity: clamp(c.sourceOpacity, DEFAULT_KALEIDO.sourceOpacity, 0, 1),
    backgroundColor: isHexColor(c.backgroundColor) ? c.backgroundColor : DEFAULT_KALEIDO.backgroundColor,
    tintColor: isHexColor(c.tintColor) ? c.tintColor : DEFAULT_KALEIDO.tintColor,
    tintStrength: clamp(c.tintStrength, DEFAULT_KALEIDO.tintStrength, 0, 1),
    trailDesaturate: clamp(c.trailDesaturate, DEFAULT_KALEIDO.trailDesaturate, 0, 1),
    seed: Math.round(clamp(c.seed, DEFAULT_KALEIDO.seed, 0, 100000))
  };
}

/** Deterministic 32-bit PRNG (Mulberry32) for seeded source staging. */
export function createPrng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable hash of a few integers, so per-source decisions never depend on iteration order. */
export function hashInt(a: number, b: number, c = 0): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
