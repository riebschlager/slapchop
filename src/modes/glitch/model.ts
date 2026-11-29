import type { CanvasSize } from '../../lib/canvasSize';
import type { GifData } from '../../types';

export interface GlitchAsset {
  id: string;
  name: string;
  src: string;
  gifData: GifData;
}

export type GlitchRecoveryPattern = 'clustered' | 'scattered' | 'motion' | 'sweep';

export interface GlitchConfig {
  spawnInterval: number;
  glitchDuration: number;
  tileScale: number;
  scaleVariation: number;
  rotation: number;
  motionDisplacement: number;
  blockSize: number;
  corruption: number;
  recoveryPattern: GlitchRecoveryPattern;
  feedbackDecay: number;
  /**
   * Motion-compensated residual added on each GIF frame change (GPU renderer
   * only): 0 is a pure warp of the frozen scene, 1 is codec-accurate.
   */
  residualGain: number;
  gifSpeed: number;
  shuffle: boolean;
  seed: number;
  backgroundColor: string;
}

export const DEFAULT_GLITCH: GlitchConfig = {
  spawnInterval: 1.5,
  glitchDuration: 1.6,
  tileScale: 0.75,
  scaleVariation: 0.4,
  rotation: 0,
  motionDisplacement: 1.2,
  blockSize: 24,
  corruption: 0.45,
  recoveryPattern: 'clustered',
  feedbackDecay: 0.12,
  residualGain: 0.6,
  gifSpeed: 1,
  shuffle: true,
  seed: 1,
  backgroundColor: '#09090b'
};

const clamp = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

export function normalizeGlitch(input: Partial<GlitchConfig> | null = {}): GlitchConfig {
  const c = input ?? {};
  const recoveryPattern: GlitchRecoveryPattern =
    c.recoveryPattern === 'scattered' || c.recoveryPattern === 'motion' || c.recoveryPattern === 'sweep'
      ? c.recoveryPattern
      : 'clustered';

  return {
    spawnInterval: clamp(c.spawnInterval, DEFAULT_GLITCH.spawnInterval, 0.2, 6),
    glitchDuration: clamp(c.glitchDuration, DEFAULT_GLITCH.glitchDuration, 0.2, 5),
    tileScale: clamp(c.tileScale, DEFAULT_GLITCH.tileScale, 0.25, 1.5),
    scaleVariation: clamp(c.scaleVariation, DEFAULT_GLITCH.scaleVariation, 0, 1),
    rotation: clamp(c.rotation, DEFAULT_GLITCH.rotation, 0, 45),
    motionDisplacement: clamp(c.motionDisplacement, DEFAULT_GLITCH.motionDisplacement, 0, 3),
    blockSize: Math.round(clamp(c.blockSize, DEFAULT_GLITCH.blockSize, 8, 64) / 4) * 4,
    corruption: clamp(c.corruption, DEFAULT_GLITCH.corruption, 0, 1),
    recoveryPattern,
    feedbackDecay: clamp(c.feedbackDecay, DEFAULT_GLITCH.feedbackDecay, 0, 0.95),
    residualGain: clamp(c.residualGain, DEFAULT_GLITCH.residualGain, 0, 1),
    gifSpeed: clamp(c.gifSpeed, DEFAULT_GLITCH.gifSpeed, 0, 4),
    shuffle: typeof c.shuffle === 'boolean' ? c.shuffle : DEFAULT_GLITCH.shuffle,
    seed: Math.round(clamp(c.seed, DEFAULT_GLITCH.seed, 0, 100000)),
    backgroundColor: typeof c.backgroundColor === 'string' && /^#[0-9a-f]{6}$/i.test(c.backgroundColor)
      ? c.backgroundColor
      : DEFAULT_GLITCH.backgroundColor
  };
}

/** Deterministic 32-bit PRNG (Mulberry32) for seeded collage & macroblock layout. */
export function createPrng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashInt(a: number, b: number, c = 0): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export interface GlitchLayerSpec {
  index: number;
  assetIndex: number;
  asset: GlitchAsset;
  spawnTime: number;
  /** Center X in design coordinates (center-origin). */
  x: number;
  /** Center Y in design coordinates (center-origin). */
  y: number;
  /** Width in design coordinates. */
  width: number;
  /** Height in design coordinates. */
  height: number;
  /** Rotation in radians. */
  rotation: number;
  /** Playback phase offset in seconds. */
  phaseOffset: number;
  /** Per-layer deterministic seed for macroblock recovery & corruption. */
  seed: number;
}

function pickAssetIndex(count: number, index: number, shuffle: boolean, seed: number): number {
  if (count <= 1) return 0;
  if (!shuffle) return index % count;

  let prev = -1;
  for (let i = 0; i <= index; i++) {
    const h = hashInt(seed, i, 7919);
    let idx = h % count;
    if (idx === prev) {
      idx = (idx + 1 + (hashInt(seed, i, 3571) % (count - 1))) % count;
    }
    prev = idx;
  }
  return prev;
}

/**
 * Resolves the deterministic placement, asset, and timing of layer `index`.
 * Coordinates are in center-origin design space so switching canvas aspect
 * re-frames the collage cleanly without mutating mode data.
 */
export function resolveGlitchLayer(
  assets: readonly GlitchAsset[],
  config: GlitchConfig,
  index: number,
  design: CanvasSize
): GlitchLayerSpec | null {
  if (assets.length === 0 || index < 0) return null;

  const assetIndex = pickAssetIndex(assets.length, index, config.shuffle, config.seed);
  const asset = assets[assetIndex];
  const layerSeed = hashInt(config.seed, index, 104729);
  const rand = createPrng(layerSeed);

  const gifW = Math.max(1, asset.gifData.width);
  const gifH = Math.max(1, asset.gifData.height);
  const aspect = gifW / gifH;

  const shortSide = Math.min(design.width, design.height);
  const scaleJitter = 1 + (rand() * 2 - 1) * config.scaleVariation * 0.5;
  const targetSpan = Math.max(64, shortSide * config.tileScale * Math.max(0.25, scaleJitter));

  let width: number;
  let height: number;
  if (aspect >= 1) {
    width = targetSpan * Math.min(1.6, aspect);
    height = width / aspect;
  } else {
    height = targetSpan * Math.min(1.6, 1 / aspect);
    width = height * aspect;
  }

  // Layer 0 anchors near the center so the stage has an immediate base;
  // subsequent layers spread across the frame so compounding fills the scene.
  const spreadX = index === 0 ? design.width * 0.08 : design.width * 0.44;
  const spreadY = index === 0 ? design.height * 0.08 : design.height * 0.44;
  const x = (rand() * 2 - 1) * spreadX;
  const y = (rand() * 2 - 1) * spreadY;
  const rotation = config.rotation > 0 ? (rand() * 2 - 1) * config.rotation * (Math.PI / 180) : 0;
  const phaseOffset = rand() * 12;

  return {
    index,
    assetIndex,
    asset,
    spawnTime: index * config.spawnInterval,
    x,
    y,
    width,
    height,
    rotation,
    phaseOffset,
    seed: layerSeed
  };
}
