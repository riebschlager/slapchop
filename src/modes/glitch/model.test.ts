import { describe, expect, it } from 'vitest';
import { DEFAULT_GLITCH, normalizeGlitch, resolveGlitchLayer, type GlitchAsset } from './model';
import type { GifData } from '../../types';

function makeAsset(id: string, w = 200, h = 150): GlitchAsset {
  const gifData = {
    width: w,
    height: h,
    totalDurationMs: 1000,
    frames: []
  } as unknown as GifData;
  return { id, name: `${id}.gif`, src: `blob:${id}`, gifData };
}

describe('normalizeGlitch', () => {
  it('returns defaults for empty or null input', () => {
    expect(normalizeGlitch(null)).toEqual(DEFAULT_GLITCH);
    expect(normalizeGlitch({})).toEqual(DEFAULT_GLITCH);
  });

  it('clamps numeric parameters and snaps blockSize to multiples of 4', () => {
    const cfg = normalizeGlitch({
      spawnInterval: 0.01,
      glitchDuration: 20,
      blockSize: 19,
      motionDisplacement: 10,
      corruption: -1,
      residualGain: 4,
      backgroundColor: 'invalid'
    });
    expect(cfg.spawnInterval).toBe(0.2);
    expect(cfg.glitchDuration).toBe(5);
    expect(cfg.blockSize).toBe(20);
    expect(cfg.motionDisplacement).toBe(3);
    expect(cfg.corruption).toBe(0);
    expect(cfg.residualGain).toBe(1);
    expect(normalizeGlitch({ residualGain: -0.5 }).residualGain).toBe(0);
    expect(normalizeGlitch({ residualGain: Number.NaN }).residualGain).toBe(DEFAULT_GLITCH.residualGain);
    expect(cfg.backgroundColor).toBe(DEFAULT_GLITCH.backgroundColor);
  });
});

describe('resolveGlitchLayer', () => {
  const assets = [makeAsset('a'), makeAsset('b'), makeAsset('c')];
  const design = { width: 1080, height: 1920 };

  it('returns null when assets are empty', () => {
    expect(resolveGlitchLayer([], DEFAULT_GLITCH, 0, design)).toBeNull();
  });

  it('is deterministic for identical inputs', () => {
    const a = resolveGlitchLayer(assets, DEFAULT_GLITCH, 4, design);
    const b = resolveGlitchLayer(assets, DEFAULT_GLITCH, 4, design);
    expect(a).toEqual(b);
  });

  it('avoids consecutive duplicate assets when shuffle is enabled with multiple assets', () => {
    let prevId = '';
    for (let i = 0; i < 20; i++) {
      const layer = resolveGlitchLayer(assets, { ...DEFAULT_GLITCH, shuffle: true }, i, design)!;
      expect(layer.asset.id).not.toBe(prevId);
      prevId = layer.asset.id;
    }
  });

  it('cycles assets in order when shuffle is disabled', () => {
    const cfg = { ...DEFAULT_GLITCH, shuffle: false };
    expect(resolveGlitchLayer(assets, cfg, 0, design)!.asset.id).toBe('a');
    expect(resolveGlitchLayer(assets, cfg, 1, design)!.asset.id).toBe('b');
    expect(resolveGlitchLayer(assets, cfg, 2, design)!.asset.id).toBe('c');
    expect(resolveGlitchLayer(assets, cfg, 3, design)!.asset.id).toBe('a');
  });
});
