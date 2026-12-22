import type { Page } from 'playwright';
import { z } from 'zod';
import { Problem, stem, type files } from './files.ts';

export type Progress = (step: number, message: string) => Promise<void>;

export const exportShape = {
  stem: stem.default('animation'),
  format: z.enum(['gif', 'webm']).default('gif').describe('GIF or WebCodecs VP9. 32 MiB output limit.'),
  size: z.enum(['compact', 'hd', 'full']).default('compact').describe('Short edge 540, 720 or 1080. Max 64M GIF or 320M WebM total pixels.'),
  duration: z.number().min(0.1).max(10).describe('Seconds. duration × fps must be a whole number ≥2.'),
  fps: z.int().min(1).max(60).default(20).describe('GIF requires a divisor of 100 for centisecond timing.')
};

export async function exportAnimation(
  page: Page,
  disk: Awaited<ReturnType<typeof files>>,
  args: z.output<z.ZodObject<typeof exportShape>>,
  signal: AbortSignal,
  report?: Progress
) {
  const { stem, format, fps, duration, size } = args;
  const count = duration * fps;
  if (Math.abs(Math.round(count) - count) > 1e-8 || Math.round(count) < 2)
    throw new Problem('Choose duration × fps equal to a whole number of frames ≥2.');
  if (format === 'gif' && 100 % fps !== 0)
    throw new Problem('For exact GIF timing choose 1, 2, 4, 5, 10, 20, 25 or 50 fps.');
  await report?.(1, 'Rendering and encoding ' + Math.round(count) + ' frames');
  signal.throwIfAborted();
  const output = await page.evaluate(
    options => window.slapchopStudy.animation(options),
    { format, fps, duration, size }
  );
  signal.throwIfAborted();
  if (output.error) throw new Problem(output.error);
  const { url, ...meta } = output;
  const bytes = Buffer.from(url.split(',')[1], 'base64');
  if (format === 'webm') {
    // webm-muxer sets Segment.Info.Duration to the last timestamp, excluding
    // the final frame's hold. Only adjust our known Float64 header in place.
    const offset = bytes.subarray(0, 512).indexOf(Buffer.from([0x44, 0x89, 0x88]));
    const lastMs = Math.floor(Math.round((meta.frames - 1) * 1e6 / fps) / 1000);
    if (offset === -1 || bytes.readDoubleBE(offset + 3) !== lastMs)
      throw new Problem('Unexpected WebM duration header. Try GIF.');
    bytes.writeDoubleBE(duration * 1000, offset + 3);
  }
  await report?.(2, 'Writing ' + bytes.length + ' bytes');
  const filename = await disk.write(stem, bytes, format, signal);
  return {
    ...meta, filename, format, fps, duration, bytes: bytes.length,
    warnings: [format === 'gif' ? '256 colors per frame' : 'Lossy VP9. Container timestamps rounded to milliseconds.']
  };
}
