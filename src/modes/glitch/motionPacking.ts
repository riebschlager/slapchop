import { MAX_MOTION_FRACTION } from './layout';
import type { GifMotionField } from './motionField';

/**
 * 8-bit packing of a motion-field frame for the GPU step shader. Each vector
 * component is a signed 16-bit fixed-point fraction of MAX_MOTION_FRACTION,
 * split across two unorm8 channels: (vx hi, vx lo, vy hi, vy lo) per cell.
 * Plain 8-bit textures sample on every backend without float-texture layouts,
 * and 16 bits keep sub-pixel precision even for a full-frame tile.
 *
 * The shader fetches the four nearest cells exactly (no filtering), decodes
 * each, then interpolates, so the encoding never blends across the byte split.
 */

/** Encoded value of a zero component; decodes to exactly 0. */
export const MOTION_ZERO = 32768;
const MOTION_STEPS = 32767;

/** Encode one component (a fraction of the GIF's size) as an integer in [1, 65535]. */
export function encodeMotionComponent(value: number): number {
  const n = Math.round((value / MAX_MOTION_FRACTION) * MOTION_STEPS) + MOTION_ZERO;
  return Number.isFinite(n) ? Math.max(1, Math.min(65535, n)) : MOTION_ZERO;
}

/** Inverse of encodeMotionComponent from its high and low bytes. Mirrors the shader's decode. */
export function decodeMotionComponent(hi: number, lo: number): number {
  return ((hi * 256 + lo - MOTION_ZERO) / MOTION_STEPS) * MAX_MOTION_FRACTION;
}

/** RGBA8 texels (`cols × rows`, row-major) for frame `frameIdx` of `field`; zero motion when the frame has no data. */
export function packMotionFrame(field: GifMotionField, frameIdx: number): Uint8Array {
  const cells = field.cols * field.rows;
  const out = new Uint8Array(cells * 4);
  const base = frameIdx * cells * 2;
  for (let i = 0; i < cells; i++) {
    const x = encodeMotionComponent(field.vectors[base + i * 2] ?? 0);
    const y = encodeMotionComponent(field.vectors[base + i * 2 + 1] ?? 0);
    out[i * 4] = x >> 8;
    out[i * 4 + 1] = x & 0xff;
    out[i * 4 + 2] = y >> 8;
    out[i * 4 + 3] = y & 0xff;
  }
  return out;
}
