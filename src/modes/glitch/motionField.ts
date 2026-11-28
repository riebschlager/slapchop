import type { GifData } from '../../types';

export interface GifMotionField {
  cols: number;
  rows: number;
  frameCount: number;
  /** Normalized (vx, vy) per [frame, row, col], in units of full-frame width/height per frame. */
  vectors: Float32Array;
  /** Scalar motion magnitude [0..1] per [frame, row, col]. */
  magnitudes: Float32Array;
}

const ANALYSIS_COLS = 16;
const ANALYSIS_ROWS = 16;
const BLOCK_PX = 4;
const ANALYSIS_W = ANALYSIS_COLS * BLOCK_PX;
const ANALYSIS_H = ANALYSIS_ROWS * BLOCK_PX;
const SEARCH_RADIUS = 5;

const motionFieldCache = new WeakMap<GifData, GifMotionField>();

/**
 * Pure block-matching motion vector estimator between two luma buffers.
 * Returns normalized (vx, vy) vectors in [-1, 1] relative to (width, height),
 * plus normalized scalar motion magnitudes.
 */
export function computeBlockMotionVectors(
  prevLuma: Uint8Array,
  currLuma: Uint8Array,
  width: number,
  height: number,
  cols: number,
  rows: number,
  searchRadius: number
): { vectors: Float32Array; magnitudes: Float32Array } {
  const blockW = Math.max(1, Math.floor(width / cols));
  const blockH = Math.max(1, Math.floor(height / rows));
  const vectors = new Float32Array(cols * rows * 2);
  const magnitudes = new Float32Array(cols * rows);
  const maxDisp = Math.max(1, searchRadius);

  for (let br = 0; br < rows; br++) {
    const by = br * blockH;
    for (let bc = 0; bc < cols; bc++) {
      const bx = bc * blockW;

      // Compute zero-motion SAD first so flat/static blocks don't drift on noise.
      let zeroSad = 0;
      for (let py = 0; py < blockH; py++) {
        const rowOff = (by + py) * width + bx;
        for (let px = 0; px < blockW; px++) {
          zeroSad += Math.abs(currLuma[rowOff + px] - prevLuma[rowOff + px]);
        }
      }

      let bestSad = zeroSad;
      let bestDx = 0;
      let bestDy = 0;

      // Only search if there is meaningful temporal change in this block.
      const threshold = blockW * blockH * 4;
      if (zeroSad > threshold) {
        for (let dy = -searchRadius; dy <= searchRadius; dy++) {
          const sy0 = by + dy;
          if (sy0 < 0 || sy0 + blockH > height) continue;
          for (let dx = -searchRadius; dx <= searchRadius; dx++) {
            if (dx === 0 && dy === 0) continue;
            const sx0 = bx + dx;
            if (sx0 < 0 || sx0 + blockW > width) continue;

            let sad = 0;
            for (let py = 0; py < blockH; py++) {
              const currOff = (by + py) * width + bx;
              const prevOff = (sy0 + py) * width + sx0;
              for (let px = 0; px < blockW; px++) {
                sad += Math.abs(currLuma[currOff + px] - prevLuma[prevOff + px]);
                if (sad >= bestSad) break;
              }
              if (sad >= bestSad) break;
            }

            if (sad < bestSad) {
              bestSad = sad;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
      }

      // Require at least a 12% SAD improvement over static to accept a motion vector.
      if (bestSad > zeroSad * 0.88) {
        bestDx = 0;
        bestDy = 0;
      }

      const idx = br * cols + bc;
      // Forward motion vector: where content moved TO in currLuma relative to prevLuma.
      const vx = -bestDx / width;
      const vy = -bestDy / height;
      vectors[idx * 2] = vx;
      vectors[idx * 2 + 1] = vy;
      magnitudes[idx] = Math.min(1, Math.hypot(bestDx, bestDy) / maxDisp);
    }
  }

  return { vectors, magnitudes };
}

function extractFrameLuma(
  ctx: CanvasRenderingContext2D,
  frame: CanvasImageSource,
  width: number,
  height: number
): Uint8Array {
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(frame, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  const luma = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    // Premultiply by alpha so transparent regions stay neutral.
    const a = data[p + 3] / 255;
    luma[i] = Math.round(((data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8) * a);
  }
  return luma;
}

/**
 * Computes and caches the block motion vector field for every frame transition
 * in `gifData`. Computed lazily once per GIF asset.
 */
export function getGifMotionField(gifData: GifData): GifMotionField {
  const cached = motionFieldCache.get(gifData);
  if (cached) return cached;

  const frameCount = gifData.frames.length;
  const cells = ANALYSIS_COLS * ANALYSIS_ROWS;
  const vectors = new Float32Array(frameCount * cells * 2);
  const magnitudes = new Float32Array(frameCount * cells);

  if (frameCount > 1 && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = ANALYSIS_W;
    canvas.height = ANALYSIS_H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    if (ctx) {
      const lumas: Uint8Array[] = [];
      for (let f = 0; f < frameCount; f++) {
        lumas.push(extractFrameLuma(ctx, gifData.frames[f].image, ANALYSIS_W, ANALYSIS_H));
      }

      for (let f = 0; f < frameCount; f++) {
        const prevIdx = (f - 1 + frameCount) % frameCount;
        const { vectors: fv, magnitudes: fm } = computeBlockMotionVectors(
          lumas[prevIdx],
          lumas[f],
          ANALYSIS_W,
          ANALYSIS_H,
          ANALYSIS_COLS,
          ANALYSIS_ROWS,
          SEARCH_RADIUS
        );
        vectors.set(fv, f * cells * 2);
        magnitudes.set(fm, f * cells);
      }
    }
  }

  const field: GifMotionField = {
    cols: ANALYSIS_COLS,
    rows: ANALYSIS_ROWS,
    frameCount,
    vectors,
    magnitudes
  };
  motionFieldCache.set(gifData, field);
  return field;
}
