import { describe, expect, it } from 'vitest';
import { analyzeMotionFrames, ANALYSIS_SIZE, computeBlockMotionVectors, MOTION_CELLS, SEARCH_RADIUS } from './motionAnalysis';

const W = ANALYSIS_SIZE;
const H = ANALYSIS_SIZE;

/** Smooth, non-repeating texture sampled at a continuous offset, so sub-pixel shifts are exact. */
function texture(shiftX = 0, shiftY = 0): Uint8Array {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x - shiftX;
      const v = y - shiftY;
      const value = 128 + 50 * Math.sin(u * 0.37 + Math.cos(v * 0.11) * 2) + 40 * Math.cos(v * 0.29 + Math.sin(u * 0.07) * 3);
      out[y * W + x] = Math.max(0, Math.min(255, Math.round(value)));
    }
  }
  return out;
}

function analyze(prev: Uint8Array, curr: Uint8Array) {
  return computeBlockMotionVectors(prev, curr, W, H, MOTION_CELLS, MOTION_CELLS, SEARCH_RADIUS);
}

/** Mean measured shift in analysis pixels over interior cells with a confident match. */
function interiorShift(result: ReturnType<typeof analyze>) {
  let sx = 0;
  let sy = 0;
  let n = 0;
  const margin = 3;
  for (let r = margin; r < MOTION_CELLS - margin; r++) {
    for (let c = margin; c < MOTION_CELLS - margin; c++) {
      const i = r * MOTION_CELLS + c;
      if (result.confidence[i] <= 0) continue;
      sx += result.vectors[i * 2] * W;
      sy += result.vectors[i * 2 + 1] * H;
      n++;
    }
  }
  return { x: sx / n, y: sy / n, cells: n };
}

describe('computeBlockMotionVectors', () => {
  it('reports no motion and no confidence for identical frames', () => {
    const frame = texture();
    const result = analyze(frame, frame);
    expect(result.vectors.every(v => v === 0)).toBe(true);
    expect(result.magnitudes.every(m => m === 0)).toBe(true);
    expect(result.confidence.every(c => c === 0)).toBe(true);
  });

  it('measures an integer shift in the direction content moved', () => {
    const shift = interiorShift(analyze(texture(), texture(3, -2)));
    expect(shift.cells).toBeGreaterThan(400);
    expect(shift.x).toBeCloseTo(3, 0);
    expect(shift.y).toBeCloseTo(-2, 0);
  });

  it('refines shifts to sub-pixel precision', () => {
    const shift = interiorShift(analyze(texture(), texture(2.5, 1.25)));
    expect(Math.abs(shift.x - 2.5)).toBeLessThan(0.3);
    expect(Math.abs(shift.y - 1.25)).toBeLessThan(0.3);
  });

  it('finds motion up to the search radius and reports magnitude against it', () => {
    const result = analyze(texture(), texture(SEARCH_RADIUS, 0));
    const shift = interiorShift(result);
    expect(shift.x).toBeCloseTo(SEARCH_RADIUS, 0);
    const mid = (MOTION_CELLS / 2) * MOTION_CELLS + MOTION_CELLS / 2;
    expect(result.magnitudes[mid]).toBeGreaterThan(0.9);
  });

  it('ignores transparent or unchanging regions', () => {
    const blank = new Uint8Array(W * H);
    const result = analyze(blank, blank);
    expect(result.confidence.every(c => c === 0)).toBe(true);

    // Low-level noise stays under the change threshold.
    const noisy = texture().map((v, i) => v + ((i * 2654435761) >>> 30));
    expect(analyze(texture(), noisy).vectors.every(v => v === 0)).toBe(true);
  });
});

describe('analyzeMotionFrames', () => {
  it('measures each frame from the previous one, wrapping frame 0 from the last', () => {
    const lumas = [texture(0, 0), texture(2, 0), texture(4, 0)];
    const result = analyzeMotionFrames(lumas, W, H, MOTION_CELLS, MOTION_CELLS, SEARCH_RADIUS);
    const cells = MOTION_CELLS * MOTION_CELLS;
    const frame = (f: number) => interiorShift({
      vectors: result.vectors.subarray(f * cells * 2, (f + 1) * cells * 2),
      magnitudes: result.magnitudes.subarray(f * cells, (f + 1) * cells),
      confidence: result.confidence.subarray(f * cells, (f + 1) * cells)
    });
    expect(frame(1).x).toBeCloseTo(2, 0);
    expect(frame(2).x).toBeCloseTo(2, 0);
    expect(frame(0).x).toBeCloseTo(-4, 0);
  });

  it('returns empty motion for a single-frame GIF', () => {
    const result = analyzeMotionFrames([texture()], W, H, MOTION_CELLS, MOTION_CELLS, SEARCH_RADIUS);
    expect(result.vectors.every(v => v === 0)).toBe(true);
  });
});
