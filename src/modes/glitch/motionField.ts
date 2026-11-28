import type { GifData } from '../../types';
import type { GlitchAsset } from './model';
import { ANALYSIS_SIZE, MOTION_CELLS, SEARCH_RADIUS } from './motionAnalysis';

export interface GifMotionField {
  cols: number;
  rows: number;
  frameCount: number;
  /** Forward (vx, vy) per [frame, row, col] as fractions of the GIF's width/height. */
  vectors: Float32Array;
  /** Motion magnitude in [0, 1] per [frame, row, col]. */
  magnitudes: Float32Array;
  /** Match confidence in [0, 1] per [frame, row, col]. */
  confidence: Float32Array;
}

/** Stand-in while a GIF's analysis is pending: one cell, and every lookup reads as zero. */
export const NO_MOTION: GifMotionField = {
  cols: 1,
  rows: 1,
  frameCount: 0,
  vectors: new Float32Array(0),
  magnitudes: new Float32Array(0),
  confidence: new Float32Array(0)
};

interface Job {
  gif: GifData;
  resolve: (field: GifMotionField) => void;
  reject: (error: unknown) => void;
}

type WorkerReply =
  | { id: number; type: 'done'; vectors: ArrayBuffer; magnitudes: ArrayBuffer; confidence: ArrayBuffer }
  | { id: number; type: 'error'; message: string };

const ready = new WeakMap<GifData, GifMotionField>();
const pending = new WeakMap<GifData, Promise<GifMotionField>>();
const failed = new WeakSet<GifData>();
const queue: Job[] = [];
const inflight = new Map<number, (reply: WorkerReply) => void>();
let pumping = false;
let worker: Worker | null = null;
let nextId = 1;

function emptyField(frameCount: number): GifMotionField {
  const cells = MOTION_CELLS * MOTION_CELLS;
  return {
    cols: MOTION_CELLS,
    rows: MOTION_CELLS,
    frameCount,
    vectors: new Float32Array(frameCount * cells * 2),
    magnitudes: new Float32Array(frameCount * cells),
    confidence: new Float32Array(frameCount * cells)
  };
}

function getWorker(): Worker {
  if (worker) return worker;
  const created = new Worker(new URL('../../workers/motionWorker.ts', import.meta.url), { type: 'module' });
  created.onmessage = (e: MessageEvent<WorkerReply>) => {
    const settle = inflight.get(e.data.id);
    inflight.delete(e.data.id);
    settle?.(e.data);
  };
  created.onerror = e => {
    // A crashed worker fails everything in flight; the next job starts a fresh one.
    const message = e.message || 'Motion worker crashed.';
    for (const [id, settle] of inflight) settle({ id, type: 'error', message });
    inflight.clear();
    created.terminate();
    if (worker === created) worker = null;
  };
  worker = created;
  return created;
}

/** Per-frame luma thumbnails, alpha-premultiplied so transparent regions stay neutral. */
function extractLumas(gif: GifData): ArrayBuffer[] {
  const canvas = document.createElement('canvas');
  canvas.width = ANALYSIS_SIZE;
  canvas.height = ANALYSIS_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D is unavailable for GIF motion analysis.');
  return gif.frames.map(frame => {
    ctx.clearRect(0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
    ctx.drawImage(frame.image, 0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
    const data = ctx.getImageData(0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE).data;
    const luma = new Uint8Array(ANALYSIS_SIZE * ANALYSIS_SIZE);
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      luma[i] = Math.round(((data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8) * (data[p + 3] / 255));
    }
    return luma.buffer;
  });
}

function analyze(gif: GifData): Promise<GifMotionField> {
  const lumas = extractLumas(gif);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    inflight.set(id, reply => {
      if (reply.type === 'error') {
        reject(new Error(reply.message));
        return;
      }
      resolve({
        cols: MOTION_CELLS,
        rows: MOTION_CELLS,
        frameCount: gif.frames.length,
        vectors: new Float32Array(reply.vectors),
        magnitudes: new Float32Array(reply.magnitudes),
        confidence: new Float32Array(reply.confidence)
      });
    });
    getWorker().postMessage(
      { id, lumas, width: ANALYSIS_SIZE, height: ANALYSIS_SIZE, cols: MOTION_CELLS, rows: MOTION_CELLS, searchRadius: SEARCH_RADIUS },
      lumas
    );
  });
}

// One GIF at a time: thumbnail extraction runs on the main thread, so
// spreading it across tasks keeps a large library load from janking the UI.
async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        job.resolve(await analyze(job.gif));
      } catch (error) {
        job.reject(error);
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  } finally {
    pumping = false;
  }
}

/**
 * Motion field for a GIF, computed once in the motion worker and cached.
 * `urgent` moves a queued GIF to the front, for layers glitching right now.
 */
export function requestGifMotionField(gif: GifData, urgent = false): Promise<GifMotionField> {
  const done = ready.get(gif);
  if (done) return Promise.resolve(done);

  const existing = pending.get(gif);
  if (existing) {
    if (urgent) {
      const at = queue.findIndex(job => job.gif === gif);
      if (at > 0) queue.unshift(...queue.splice(at, 1));
    }
    return existing;
  }

  if (gif.frames.length < 2) {
    const field = emptyField(gif.frames.length);
    ready.set(gif, field);
    return Promise.resolve(field);
  }

  const promise = new Promise<GifMotionField>((resolve, reject) => {
    const job = { gif, resolve, reject };
    if (urgent) queue.unshift(job);
    else queue.push(job);
    void pump();
  }).then(
    field => {
      ready.set(gif, field);
      pending.delete(gif);
      return field;
    },
    error => {
      pending.delete(gif);
      failed.add(gif);
      console.error('GIF Glitch motion analysis failed; this GIF will glitch without motion.', error);
      throw error;
    }
  );
  pending.set(gif, promise);
  return promise;
}

/**
 * The GIF's motion field if analysis has finished, otherwise null after
 * queuing it urgently. Live rendering treats null as no motion.
 */
export function getGifMotionField(gif: GifData): GifMotionField | null {
  const field = ready.get(gif);
  if (field) return field;
  if (!failed.has(gif)) requestGifMotionField(gif, true).catch(() => { /* reported by requestGifMotionField */ });
  return null;
}

/** Queue analysis for a library without waiting, so motion is ready before layers need it. */
export function prewarmGlitchMotion(assets: readonly GlitchAsset[]): void {
  for (const asset of assets) {
    if (ready.has(asset.gifData) || pending.has(asset.gifData) || failed.has(asset.gifData)) continue;
    requestGifMotionField(asset.gifData).catch(() => { /* reported by requestGifMotionField */ });
  }
}

/**
 * Resolves once every GIF in the library has its motion field. Exports await
 * this so their frames never depend on how quickly analysis finished.
 */
export async function prepareGlitchMotion(assets: readonly GlitchAsset[]): Promise<void> {
  const gifs = [...new Set(assets.map(asset => asset.gifData))];
  try {
    await Promise.all(gifs.map(gif => requestGifMotionField(gif)));
  } catch (error) {
    throw new Error(`GIF Glitch could not analyze GIF motion: ${error instanceof Error ? error.message : String(error)}`);
  }
}
