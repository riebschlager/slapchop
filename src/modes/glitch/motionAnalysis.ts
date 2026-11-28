/**
 * Pure block-matching motion analysis for GIF Glitch. No DOM access, so it
 * runs in the motion worker and in unit tests.
 */

/** Analysis thumbnail side in pixels; every GIF is resampled to this square. */
export const ANALYSIS_SIZE = 128;
/** Motion cells per side; each covers ANALYSIS_SIZE / MOTION_CELLS pixels. */
export const MOTION_CELLS = 32;
/** Search range in analysis pixels per frame. */
export const SEARCH_RADIUS = 8;

export interface MotionVectors {
  /** Forward (vx, vy) per cell as fractions of frame width/height, sub-pixel. */
  vectors: Float32Array;
  /** Displacement length normalized by the search radius, in [0, 1]. */
  magnitudes: Float32Array;
  /** How much better the match is than no motion, in [0, 1]; 0 for static or ambiguous cells. */
  confidence: Float32Array;
}

function blockSad(
  prev: Uint8Array,
  curr: Uint8Array,
  width: number,
  bx: number,
  by: number,
  sx: number,
  sy: number,
  blockW: number,
  blockH: number,
  limit: number
): number {
  let sad = 0;
  for (let py = 0; py < blockH; py++) {
    const currOff = (by + py) * width + bx;
    const prevOff = (sy + py) * width + sx;
    for (let px = 0; px < blockW; px++) {
      sad += Math.abs(curr[currOff + px] - prev[prevOff + px]);
    }
    if (sad >= limit) return sad;
  }
  return sad;
}

/** Parabolic peak offset in [-0.5, 0.5] from SADs at -1, 0, +1. */
function subPixelOffset(left: number, centre: number, right: number): number {
  const denom = left - 2 * centre + right;
  if (!Number.isFinite(left) || !Number.isFinite(right) || denom <= 0) return 0;
  const offset = (left - right) / (2 * denom);
  return offset < -0.5 ? -0.5 : offset > 0.5 ? 0.5 : offset;
}

/**
 * Motion vectors from `prevLuma` to `currLuma` by exhaustive block matching,
 * refined to sub-pixel precision with a parabolic fit around the best match.
 */
export function computeBlockMotionVectors(
  prevLuma: Uint8Array,
  currLuma: Uint8Array,
  width: number,
  height: number,
  cols: number,
  rows: number,
  searchRadius: number
): MotionVectors {
  const blockW = Math.max(1, Math.floor(width / cols));
  const blockH = Math.max(1, Math.floor(height / rows));
  const vectors = new Float32Array(cols * rows * 2);
  const magnitudes = new Float32Array(cols * rows);
  const confidence = new Float32Array(cols * rows);
  const maxDisp = Math.max(1, searchRadius);
  // Below this, a block's change is treated as noise and not searched.
  const changeThreshold = blockW * blockH * 4;

  for (let br = 0; br < rows; br++) {
    const by = br * blockH;
    for (let bc = 0; bc < cols; bc++) {
      const bx = bc * blockW;
      const zeroSad = blockSad(prevLuma, currLuma, width, bx, by, bx, by, blockW, blockH, Infinity);
      if (zeroSad <= changeThreshold) continue;

      let bestSad = zeroSad;
      let bestDx = 0;
      let bestDy = 0;
      for (let dy = -searchRadius; dy <= searchRadius; dy++) {
        const sy = by + dy;
        if (sy < 0 || sy + blockH > height) continue;
        for (let dx = -searchRadius; dx <= searchRadius; dx++) {
          if (dx === 0 && dy === 0) continue;
          const sx = bx + dx;
          if (sx < 0 || sx + blockW > width) continue;
          const sad = blockSad(prevLuma, currLuma, width, bx, by, sx, sy, blockW, blockH, bestSad);
          if (sad < bestSad) {
            bestSad = sad;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }

      // Require a clear improvement over "no motion" to accept a vector.
      if (bestSad > zeroSad * 0.88) continue;

      const sadAt = (dx: number, dy: number) => {
        const sx = bx + dx;
        const sy = by + dy;
        if (sx < 0 || sy < 0 || sx + blockW > width || sy + blockH > height) return Infinity;
        return blockSad(prevLuma, currLuma, width, bx, by, sx, sy, blockW, blockH, Infinity);
      };
      const fx = subPixelOffset(sadAt(bestDx - 1, bestDy), bestSad, sadAt(bestDx + 1, bestDy));
      const fy = subPixelOffset(sadAt(bestDx, bestDy - 1), bestSad, sadAt(bestDx, bestDy + 1));
      const mx = bestDx + fx;
      const my = bestDy + fy;

      const idx = br * cols + bc;
      // The block came from (bx + mx, by + my) in prev, so content moved by -m.
      vectors[idx * 2] = -mx / width;
      vectors[idx * 2 + 1] = -my / height;
      magnitudes[idx] = Math.min(1, Math.hypot(mx, my) / maxDisp);
      confidence[idx] = zeroSad > 0 ? 1 - bestSad / zeroSad : 0;
    }
  }

  return { vectors, magnitudes, confidence };
}

/**
 * Motion for every frame transition of a looping GIF, frame `f` measured from
 * frame `f - 1` (frame 0 from the last frame). Arrays are frame-major.
 */
export function analyzeMotionFrames(
  lumas: readonly Uint8Array[],
  width: number,
  height: number,
  cols: number,
  rows: number,
  searchRadius: number
): MotionVectors {
  const n = lumas.length;
  const cells = cols * rows;
  const vectors = new Float32Array(n * cells * 2);
  const magnitudes = new Float32Array(n * cells);
  const confidence = new Float32Array(n * cells);
  if (n < 2) return { vectors, magnitudes, confidence };
  for (let f = 0; f < n; f++) {
    const result = computeBlockMotionVectors(lumas[(f - 1 + n) % n], lumas[f], width, height, cols, rows, searchRadius);
    vectors.set(result.vectors, f * cells * 2);
    magnitudes.set(result.magnitudes, f * cells);
    confidence.set(result.confidence, f * cells);
  }
  return { vectors, magnitudes, confidence };
}
