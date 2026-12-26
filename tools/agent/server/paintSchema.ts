import { Problem } from './files.ts';
import { z } from 'zod';
import { MAX_HALF_EXTENT } from '../../../src/lib/canvasSize.ts';
import {
  MAX_PAINT_DISTANCE, MAX_PAINT_DURATION, MAX_PAINT_POINTS, pathDistance, buildPaintDabs
} from '../../../src/modes/paint/model.ts';
import type { SerializedPaint } from '../../../src/modes/paint/project.ts';

const range = (min: number, max: number) => z.number().min(min).max(max);
const fraction = range(0, 1);
const angle = range(-180, 180);
export const name = z.string().min(1).max(180);
export const brush = z.strictObject({
  pattern: z.enum(['round', 'flat', 'bristle', 'dots', 'stripes']),
  size: range(24, 600), spacing: range(0.1, 1), opacity: fraction, rotation: angle,
  scatter: fraction, imageZoom: range(0.25, 4), imageRotation: angle,
  gifSpeed: range(0, 4), lifetime: range(0, 60)
});
export const auto = z.strictObject({
  enabled: z.boolean(), seed: z.int().min(0).max(2147483647),
  gesture: z.enum(['mixed', 'arcs', 'flicks', 'lines', 'angles']),
  duration: range(0.15, 8), pause: range(0, 10), reach: range(60, 1800), variation: fraction
});
const settings = brush.extend({
  replay: z.boolean(), speed: range(0.1, 4), phase: fraction,
  direction: z.enum(['forward', 'reverse', 'ping-pong']), constantSpeed: z.boolean(), delay: range(0, 10)
});
export const points = z.array(z.strictObject({
  x: range(-MAX_HALF_EXTENT.x, MAX_HALF_EXTENT.x),
  y: range(-MAX_HALF_EXTENT.y, MAX_HALF_EXTENT.y), time: range(0, MAX_PAINT_DURATION)
})).min(1).max(MAX_PAINT_POINTS).refine(p => p[0]?.time === 0 &&
  p.every((v, i) => !i || v.time >= p[i - 1].time) && pathDistance(p) <= MAX_PAINT_DISTANCE,
'Start at zero, use nondecreasing seconds and stay within 50000 px');
export const stroke = settings.extend({
  name, hidden: z.boolean(), sourceOffset: range(0, 86400), seed: z.int()
});
export const paintLimits = {
  seconds: 60, deposits: 250000, dabPixels: 4e9, totalPoints: 20000, strokes: 32, sources: 256
};

const payload = z.strictObject({
  version: z.literal([1, 2]),
  autopaint: auto.extend({ brush: settings }).optional(),
  assets: z.array(z.strictObject({
    id: z.uuid(), name, assetId: z.uuid(), retired: z.boolean().optional()
  })).max(paintLimits.sources),
  strokes: z.array(stroke.extend({ id: z.uuid(), assetId: z.uuid(), points })).max(paintLimits.strokes)
});

// Charge hidden strokes too. Count saved marks plus replay, including the
// partial passes at the phase and time boundaries.
export function validatePaint(input: unknown): SerializedPaint {
  // Bound collection sizes before Zod walks every element of a malformed file.
  if (input && typeof input === 'object') {
    if ('assets' in input && Array.isArray(input.assets) && input.assets.length > paintLimits.sources)
      throw new Problem('Paint source limit exceeded.');
    if ('strokes' in input && Array.isArray(input.strokes)) {
      if (input.strokes.length > paintLimits.strokes) throw new Problem('Paint stroke limit exceeded.');
      if (input.strokes.reduce((sum, s) => sum + (Array.isArray(s?.points) ? s.points.length : 0), 0) > paintLimits.totalPoints)
        throw new Problem('Paint point limit exceeded.');
    }
  }
  const paint = payload.parse(input);
  const ids = new Set(paint.assets.map(a => a.id));
  if ((paint.version === 2) !== !!paint.autopaint || ids.size !== paint.assets.length) throw Error();
  let deposits = 0, pixels = 0;
  function charge(n: number, size: number) {
    deposits += n;
    pixels += n * size ** 2;
    if (deposits > paintLimits.deposits || pixels > paintLimits.dabPixels)
      throw new Problem('Paint replay budget exceeded over 60 s. Increase spacing, pass duration or pause, or reduce size or reach.');
  }
  for (const s of paint.strokes) {
    if (ids.has(s.id) || !paint.assets.some(a => a.id === s.assetId)) throw Error();
    ids.add(s.id);
    const period = Math.max(1 / 30, s.points.at(-1).time) / s.speed + s.delay;
    charge(buildPaintDabs(s).length * (s.replay ? 3 + Math.ceil(paintLimits.seconds / period) : 1), s.size);
  }
  const a = paint.autopaint;
  if (a?.enabled && paint.assets.some(source => !source.retired)) {
    // Longest arc: horizontal travel plus total vertical variation
    // (1 + 2×0.65 + 6×0.07) × reach. Clipping can add 30 Hz holds.
    const slots = 1 + Math.ceil(paintLimits.seconds / (a.duration + a.pause));
    const dabs = 1 + Math.ceil(3 * a.reach / (a.brush.size * a.brush.spacing)) + Math.ceil(30 * a.duration);
    charge(slots * dabs, a.brush.size);
  }
  return paint;
}
