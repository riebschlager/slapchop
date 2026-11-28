import { describe, expect, it } from 'vitest';
import type { GifData } from '../../types';
import {
  blockShiftSource,
  blockSizePx,
  displacementStrength,
  feedbackPadding,
  feedbackRegion,
  layerBounds,
  MAX_MOTION_FRACTION,
  motionCellAt
} from './layout';
import { createPrng, GlitchLayerSpec, normalizeGlitch } from './model';
import type { GifMotionField } from './motionField';

const design = { width: 1080, height: 1920 };

function spec(overrides: Partial<GlitchLayerSpec> = {}): GlitchLayerSpec {
  return {
    index: 1,
    assetIndex: 0,
    asset: { id: 'a', name: 'a.gif', src: 'a', gifData: {} as GifData },
    spawnTime: 0,
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    rotation: 0,
    phaseOffset: 0,
    seed: 1,
    ...overrides
  };
}

/** A one-frame field whose every cell moves by (vx, vy). */
function uniformField(vx: number, vy: number, cols = 4, rows = 4): GifMotionField {
  const cells = cols * rows;
  const vectors = new Float32Array(cells * 2);
  for (let i = 0; i < cells; i++) {
    vectors[i * 2] = vx;
    vectors[i * 2 + 1] = vy;
  }
  return { cols, rows, frameCount: 1, vectors, magnitudes: new Float32Array(cells), confidence: new Float32Array(cells) };
}

describe('layerBounds', () => {
  it('maps a centred layer to output pixels', () => {
    const b = layerBounds(spec(), 540, 960, design)!;
    expect(b.cx).toBe(270);
    expect(b.cy).toBe(480);
    expect([b.x0, b.y0, b.x1, b.y1]).toEqual([170, 405, 370, 555]);
  });

  it('grows the axis-aligned bounds for rotation and clamps to the output', () => {
    const b = layerBounds(spec({ rotation: Math.PI / 4, x: -500 }), 1080, 1920, design)!;
    expect(b.x0).toBe(0);
    expect(b.y1 - b.y0).toBeGreaterThan(300);
  });

  it('returns null for a layer entirely outside the output', () => {
    expect(layerBounds(spec({ x: 2000 }), 1080, 1920, design)).toBeNull();
  });
});

describe('motionCellAt', () => {
  it('finds cells in the unrotated GIF and rejects points outside it', () => {
    const b = layerBounds(spec(), 1080, 1920, design)!;
    expect(motionCellAt(b, 4, 4, b.cx - 199, b.cy - 149)).toBe(0);
    expect(motionCellAt(b, 4, 4, b.cx + 199, b.cy + 149)).toBe(15);
    expect(motionCellAt(b, 4, 4, b.cx + 201, b.cy)).toBe(-1);
  });
});

describe('blockSizePx', () => {
  it('scales with output width and never drops below 4 px', () => {
    const config = normalizeGlitch({ blockSize: 24 });
    expect(blockSizePx(config, 1080, design)).toBe(24);
    expect(blockSizePx(config, 540, design)).toBe(12);
    expect(blockSizePx(config, 100, design)).toBe(4);
  });
});

describe('blockShiftSource', () => {
  const full = { x: 0, y: 0, width: 1080, height: 1920 };

  it('returns null for static blocks and blocks outside the GIF', () => {
    const b = layerBounds(spec(), 1080, 1920, design)!;
    expect(blockShiftSource(b, uniformField(0, 0), 0, 1, b.x0, b.y0, 24, 24, full)).toBeNull();
    const rotated = layerBounds(spec({ rotation: Math.PI / 4 }), 1080, 1920, design)!;
    expect(blockShiftSource(rotated, uniformField(0.05, 0), 0, 1, rotated.x0, rotated.y0, 4, 4, full)).toBeNull();
  });

  it('reads from upstream of the motion, rotated with the layer', () => {
    const b = layerBounds(spec(), 1080, 1920, design)!;
    // 0.05 of a 400 px wide layer is 20 px rightward motion, so the block reads 20 px to the left.
    expect(blockShiftSource(b, uniformField(0.05, 0), 0, 1, 500, 900, 24, 24, full)).toEqual({ x: 480, y: 900 });
    const quarter = layerBounds(spec({ rotation: Math.PI / 2 }), 1080, 1920, design)!;
    expect(blockShiftSource(quarter, uniformField(0.05, 0), 0, 1, 530, 950, 24, 24, full)).toEqual({ x: 530, y: 930 });
  });

  it('clamps reads to the given rect', () => {
    const b = layerBounds(spec(), 1080, 1920, design)!;
    const clamp = { x: 330, y: 800, width: 400, height: 300 };
    expect(blockShiftSource(b, uniformField(0.05, 0), 0, 1, 340, 900, 24, 24, clamp)).toEqual({ x: 330, y: 900 });
  });
});

describe('feedbackRegion', () => {
  it('is the bounds when nothing can move', () => {
    const b = layerBounds(spec(), 1080, 1920, design)!;
    expect(feedbackPadding(b, 0)).toEqual({ x: 0, y: 0 });
    expect(feedbackRegion(b, 0, 1080, 1920)).toEqual({ x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 });
  });

  it('covers every one-step block read, so clamping to it matches clamping to the output', () => {
    const rand = createPrng(42);
    const strength = displacementStrength(normalizeGlitch({ motionDisplacement: 3 }));
    const extremes = [-MAX_MOTION_FRACTION, 0, MAX_MOTION_FRACTION];
    const full = { x: 0, y: 0, width: 1080, height: 1920 };

    for (let trial = 0; trial < 24; trial++) {
      const s = spec({
        x: (rand() * 2 - 1) * 600,
        y: (rand() * 2 - 1) * 1000,
        width: 64 + rand() * 900,
        height: 64 + rand() * 900,
        rotation: (rand() * 2 - 1) * Math.PI / 4
      });
      const b = layerBounds(s, 1080, 1920, design);
      if (!b) continue;
      const region = feedbackRegion(b, strength, 1080, 1920);
      const blockPx = 32;
      for (const vx of extremes) {
        for (const vy of extremes) {
          const mf = uniformField(vx, vy);
          for (let py = b.y0; py < b.y1; py += blockPx) {
            for (let px = b.x0; px < b.x1; px += blockPx) {
              const bw = Math.min(blockPx, b.x1 - px);
              const bh = Math.min(blockPx, b.y1 - py);
              const wide = blockShiftSource(b, mf, 0, strength, px, py, bw, bh, full);
              const tight = blockShiftSource(b, mf, 0, strength, px, py, bw, bh, region);
              expect(tight).toEqual(wide);
            }
          }
        }
      }
    }
  });
});
