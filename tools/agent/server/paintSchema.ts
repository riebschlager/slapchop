import { z } from 'zod';
import { MAX_HALF_EXTENT } from '../../../src/lib/canvasSize.ts';
import {
  MAX_PAINT_DISTANCE, MAX_PAINT_DURATION, MAX_PAINT_POINTS, pathDistance, buildPaintDabs
} from '../../../src/modes/paint/model.ts';
import type { SerializedPaint } from '../../../src/modes/paint/project.ts';

const range = (min: number, max: number) => z.number().min(min).max(max);
const fraction = range(0, 1);
const angle = range(-180, 180);
const name = z.string().min(1).max(180);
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
const payload = z.strictObject({
  version: z.union([z.literal(1), z.literal(2)]),
  autopaint: auto.extend({ brush: settings }).optional(),
  assets: z.array(z.strictObject({
    id: z.uuid(), name, assetId: z.uuid(), retired: z.boolean().optional()
  })).max(256),
  strokes: z.array(stroke.extend({ id: z.uuid(), assetId: z.uuid(), points })).max(32)
});

// Cap replay work even for a path crossing the entire frame in one tick.
export function validatePaint(input: unknown): SerializedPaint {
  const paint = payload.parse(input);
  const ids = new Set(paint.assets.map(a => a.id));
  if ((paint.version === 2) !== !!paint.autopaint || ids.size !== paint.assets.length) throw Error();
  let deposits = 0;
  for (const s of paint.strokes) {
    if (ids.has(s.id) || !paint.assets.some(a => a.id === s.assetId)) throw Error();
    ids.add(s.id);
    const period = Math.max(1 / 30, s.points.at(-1).time) / s.speed + s.delay;
    deposits += buildPaintDabs(s).length * (s.replay ? 3 + Math.ceil(60 / period) : 1);
    if (deposits > 250000) throw Error();
  }
  return paint;
}
