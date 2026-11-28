import { analyzeMotionFrames } from '../modes/glitch/motionAnalysis';

// GIF Glitch motion analysis off the main thread. Receives one GIF's
// per-frame luma thumbnails (transferred) and returns its motion field.

type InMsg = {
  id: number;
  lumas: ArrayBuffer[];
  width: number;
  height: number;
  cols: number;
  rows: number;
  searchRadius: number;
};

type OutMsg =
  | { id: number; type: 'done'; vectors: ArrayBuffer; magnitudes: ArrayBuffer; confidence: ArrayBuffer }
  | { id: number; type: 'error'; message: string };

const post = (msg: OutMsg, transfer?: Transferable[]) =>
  (postMessage as (m: OutMsg, t?: Transferable[]) => void)(msg, transfer);

self.onmessage = (e: MessageEvent<InMsg>) => {
  const { id, lumas, width, height, cols, rows, searchRadius } = e.data;
  try {
    const result = analyzeMotionFrames(lumas.map(buffer => new Uint8Array(buffer)), width, height, cols, rows, searchRadius);
    post(
      { id, type: 'done', vectors: result.vectors.buffer as ArrayBuffer, magnitudes: result.magnitudes.buffer as ArrayBuffer, confidence: result.confidence.buffer as ArrayBuffer },
      [result.vectors.buffer as ArrayBuffer, result.magnitudes.buffer as ArrayBuffer, result.confidence.buffer as ArrayBuffer]
    );
  } catch (err) {
    post({ id, type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
