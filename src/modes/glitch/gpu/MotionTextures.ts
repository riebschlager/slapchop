import { BufferImageSource, Texture } from 'pixi.js';
import type { GifData } from '../../../types';
import { NO_MOTION, type GifMotionField } from '../motionField';
import { packMotionFrame } from '../motionPacking';

function createMotionTexture(data: Uint8Array, cols: number, rows: number): Texture {
  return new Texture({
    source: new BufferImageSource({
      resource: data,
      width: cols,
      height: rows,
      format: 'rgba8unorm',
      // The bytes are packed integers, not colour: premultiplying would corrupt them.
      alphaMode: 'no-premultiply-alpha',
      scaleMode: 'nearest',
      autoGarbageCollect: false
    })
  });
}

/**
 * Packed motion-vector data textures per (GIF, frame), created lazily on first
 * use and shared by the preview and export glitch renderers. The owner sweeps
 * them with the GIF's frame textures and destroys them on mode switch.
 */
export class GlitchMotionTextures {
  private readonly byGif = new Map<GifData, { field: GifMotionField; frames: (Texture | undefined)[] }>();
  private zeroTexture: Texture | null = null;

  /** One cell of zero motion, for GIFs whose analysis is pending. */
  get zero(): Texture {
    this.zeroTexture ??= createMotionTexture(packMotionFrame(NO_MOTION, 0), NO_MOTION.cols, NO_MOTION.rows);
    return this.zeroTexture;
  }

  get(gif: GifData, field: GifMotionField, frameIdx: number): Texture {
    let entry = this.byGif.get(gif);
    // Analysis results are immutable once cached, but guard against a re-analysed GIF.
    if (entry && entry.field !== field) {
      this.release(gif);
      entry = undefined;
    }
    if (!entry) {
      entry = { field, frames: [] };
      this.byGif.set(gif, entry);
    }
    let texture = entry.frames[frameIdx];
    if (!texture) {
      texture = createMotionTexture(packMotionFrame(field, frameIdx), field.cols, field.rows);
      entry.frames[frameIdx] = texture;
    }
    return texture;
  }

  /** Destroy textures of every GIF not in `keep`. */
  sweep(keep: ReadonlySet<GifData>): void {
    for (const gif of this.byGif.keys()) if (!keep.has(gif)) this.release(gif);
  }

  destroy(): void {
    for (const gif of [...this.byGif.keys()]) this.release(gif);
    this.zeroTexture?.destroy(true);
    this.zeroTexture = null;
  }

  /** Live texture count, for leak checks. */
  get size(): number {
    let n = this.zeroTexture ? 1 : 0;
    for (const entry of this.byGif.values()) for (const t of entry.frames) if (t) n++;
    return n;
  }

  private release(gif: GifData): void {
    const entry = this.byGif.get(gif);
    if (!entry) return;
    for (const texture of entry.frames) texture?.destroy(true);
    this.byGif.delete(gif);
  }
}
