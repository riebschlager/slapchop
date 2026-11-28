import { describe, expect, it } from 'vitest';
import { computeBlockMotionVectors } from './motionField';

describe('computeBlockMotionVectors', () => {
  it('returns zero vectors for identical frames', () => {
    const w = 32;
    const h = 32;
    const frame = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        frame[y * w + x] = ((x * 7 + y * 13) & 0xff);
      }
    }
    const { vectors, magnitudes } = computeBlockMotionVectors(frame, frame, w, h, 4, 4, 4);
    expect(vectors.every(v => v === 0)).toBe(true);
    expect(magnitudes.every(m => m === 0)).toBe(true);
  });

  it('detects rightward motion when texture shifts right', () => {
    const w = 32;
    const h = 32;
    const prev = new Uint8Array(w * h);
    const curr = new Uint8Array(w * h);
    const shiftX = 3;

    // Textured checkerboard + gradient so every interior block has strong uniqueness
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const val = (x % 6 < 3 ? 200 : 30) + ((y * 5) % 40);
        prev[y * w + x] = val;
        const sx = Math.max(0, x - shiftX);
        curr[y * w + x] = (sx % 6 < 3 ? 200 : 30) + ((y * 5) % 40);
      }
    }

    const { vectors, magnitudes } = computeBlockMotionVectors(prev, curr, w, h, 4, 4, 4);
    // Check an interior block (row 1, col 1 -> index 5)
    const idx = 1 * 4 + 1;
    expect(vectors[idx * 2]).toBeGreaterThan(0);
    expect(magnitudes[idx]).toBeGreaterThan(0);
  });
});
