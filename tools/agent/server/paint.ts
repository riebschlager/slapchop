import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DEFAULT_PAINT_SETTINGS, MAX_PAINT_POINTS, MAX_PAINT_DURATION, MAX_PAINT_DISTANCE } from '../../../src/modes/paint/model.ts';
import { DEFAULT_AUTOPAINT } from '../../../src/modes/paint/autopaint.ts';
import { ref, EditError, resolver, pruneMedia } from './batch.ts';
import { aspects, id, Problem } from './files.ts';
import { color, effects, validate, type Study } from './project.ts';
import { auto, brush, name, points, stroke, paintLimits } from './paintSchema.ts';

const target = z.union([ref, z.uuid()]);
const patch = stroke.partial().extend({ source: target.optional(), points: points.optional() });
const autopaint = auto.partial().extend({ brush: brush.partial().optional() });
export const paintOperations = z.array(z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('setCanvas'), aspect: z.enum(aspects).optional(), background: color.optional() }),
  z.strictObject({ op: z.literal('setEffects'), patch: effects.partial() }),
  z.strictObject({ op: z.literal('addSource'), ref, assetId: id, name: name.optional() }),
  z.strictObject({ op: z.literal('replaceSource'), target, assetId: id }),
  z.strictObject({ op: z.literal('setSource'), target, patch: z.strictObject({ retired: z.boolean().optional(), name: name.optional() }) }),
  z.strictObject({ op: z.literal('moveSource'), target, index: z.int().min(0).max(255) }),
  z.strictObject({ op: z.literal('removeSource'), target }),
  z.strictObject({ op: z.literal('addStroke'), ref, source: target, points, patch: stroke.partial().optional() }),
  z.strictObject({ op: z.literal('duplicateStroke'), ref, target, patch: patch.optional() }),
  z.strictObject({ op: z.literal('setStroke'), target, patch }),
  z.strictObject({ op: z.literal('moveStroke'), target, index: z.int().min(0).max(31) }),
  z.strictObject({ op: z.literal('removeStroke'), target }),
  z.strictObject({ op: z.literal('setAutopaint'), patch: autopaint })
])).min(1).max(64);

const defaults = { ...DEFAULT_PAINT_SETTINGS, hidden: false, sourceOffset: 0, seed: 1 };
export const paintCapabilities = {
  editing: {
    operations: paintOperations.element.options.map(o => o.shape.op.value),
    batch: '1–64 operations. target/source = UUID or earlier unique ref. move indices start at 0 (bottom stroke). Use get_project for IDs and get_stroke for path pages. Render solo via strokeId or autopaintOnly.',
    sources: 'addSource uses catalog SHA-256 assetId. replaceSource changes every use. setSource retired excludes from Autopaint only. removeSource requires no strokes using it. 48 MiB reads per batch.',
    example: [{ op: 'addSource', assetId: '<sha256>', ref: 'ink' },
      { op: 'addStroke', ref: 'sweep', source: 'ink', points: [{ x: -350, y: 200, time: 0 }, { x: 300, y: -150, time: 1 }],
        patch: { pattern: 'bristle', replay: true, lifetime: 0.7 } }]
  },
  stroke: {
    defaults, maxPoints: MAX_PAINT_POINTS, maxSeconds: MAX_PAINT_DURATION, maxDistance: MAX_PAINT_DISTANCE,
    path: 'One or more {x,y,time}, ±960 px, time in nondecreasing seconds from 0. Single point stamps once. Holds deposit at 30 Hz. setStroke.patch can replace points or source. hidden skips drawing.',
    replay: 'Saved marks already present at zero, sampled at sourceOffset (0–86400 s) + dab time × gifSpeed. replay adds passes sampling at offset + birth × gifSpeed. speed 0.1–4×, delay 0–10 s after pass, phase 0–1 of pass plus delay. forward, reverse or ping-pong. constantSpeed redistributes timing by distance.',
    review: 'Rebuild from zero per seek. Accumulation and fading can prevent recurrence even at matched periods. Review the cut visually.'
  },
  brush: {
    patterns: brush.shape.pattern.options,
    controls: 'size 24–600 px, spacing 0.1–1 diameters, opacity and scatter 0–1, rotation and imageRotation ±180 degrees, imageZoom 0.25–4×, gifSpeed 0–4×, lifetime 0 accumulates or fades linearly over ≤60 s. Stroke seed is a safe integer for scatter.'
  },
  autopaint: {
    defaults: { ...DEFAULT_AUTOPAINT, brush: z.object(brush.shape).parse(DEFAULT_AUTOPAINT.brush) },
    gestures: auto.shape.gesture.options,
    controls: 'setAutopaint.patch merges brush fields. enabled draws above strokes using seeded shuffle of nonretired sources. seed 0–2147483647, duration 0.15–8 s + pause 0–10 s per slot, reach 60–1800 px, variation 0–1. Generated paths are transient.'
  }
};

export async function editPaint(json: string, blank: string, ops: unknown, read: (id: string) => Promise<Buffer>) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 64)
    throw new EditError(0, 'operations', 'Supply 1–64 operations');
  let pointCount = 0;
  for (const [i, op] of ops.entries()) {
    for (const path of [op?.points, op?.patch?.points]) {
      if (Array.isArray(path)) pointCount += path.length;
      if (pointCount > paintLimits.totalPoints) throw new EditError(i, 'points', 'Batch point limit exceeded');
    }
  }
  const parsed = paintOperations.safeParse(ops);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new EditError(Number(issue.path[0] ?? 0), issue.path.slice(1).join('.') || 'op', issue.message);
  }
  const pixels = new Map<string, number>();
  const doc = validate(json, blank, pixels);
  if (doc.appMode !== 'gif-paint') throw new Problem('Expected GIF Paint');
  const { paint, assets } = doc;
  const { assets: sources, strokes } = paint;
  const refs = new Map<string, string>();
  const resolve = resolver(assets, pixels, read);

  for (const [i, op] of parsed.data.entries()) {
    function fail(field: string, reason: string): never { throw new EditError(i, field, reason); }
    function find<T extends { id: string }>(items: T[], key: string, field = 'target') {
      return items.find(item => item.id === (refs.get(key) ?? key)) ?? fail(field, 'Unknown or removed ID or ref');
    }
    function move<T>(items: T[], item: T, index: number) {
      if (index >= items.length) fail('index', 'Outside current stack');
      items.splice(items.indexOf(item), 1);
      items.splice(index, 0, item);
    }
    if ('ref' in op && refs.has(op.ref)) fail('ref', 'Duplicate ref');
    if ('patch' in op && op.patch && !Object.keys(op.patch).length) fail('patch', 'Empty patch');
    switch (op.op) {
      case 'setCanvas':
        if (!op.aspect && !op.background) fail('aspect', 'Supply aspect or background');
        if (op.aspect) doc.canvasAspect = op.aspect;
        if (op.background) doc.canvasBg = op.background;
        break;
      case 'setEffects':
        Object.assign(doc.masterFx, op.patch);
        break;
      case 'addSource': {
        if (sources.length >= paintLimits.sources) fail('ref', 'Source limit');
        const id = randomUUID();
        sources.push({ id, name: op.name ?? op.ref + '.gif', assetId: await resolve(op.assetId, i), retired: false });
        refs.set(op.ref, id);
        break;
      }
      case 'replaceSource':
        find(sources, op.target).assetId = await resolve(op.assetId, i);
        break;
      case 'setSource':
        Object.assign(find(sources, op.target), op.patch);
        break;
      case 'moveSource':
        move(sources, find(sources, op.target), op.index);
        break;
      case 'removeSource': {
        const source = find(sources, op.target);
        if (strokes.some(s => s.assetId === source.id)) fail('target', 'Source in use. Retire it or reassign strokes first.');
        sources.splice(sources.indexOf(source), 1);
        break;
      }
      case 'addStroke':
      case 'duplicateStroke':
      case 'setStroke': {
        const target = op.op === 'addStroke'
          ? { ...defaults, id: randomUUID(), name: op.ref, points: op.points, assetId: find(sources, op.source, 'source').id }
          : op.op === 'duplicateStroke'
          ? { ...find(strokes, op.target), id: randomUUID(), name: op.ref }
          : find(strokes, op.target);
        const changes: z.output<typeof patch> = op.patch ?? {};
        const { source, ...fields } = changes;
        Object.assign(target, fields);
        if (source) target.assetId = find(sources, source, 'patch.source').id;
        if (op.op !== 'setStroke') {
          if (strokes.length >= paintLimits.strokes) fail('ref', 'Stroke limit');
          strokes.push(target);
          refs.set(op.ref, target.id);
        }
        break;
      }
      case 'moveStroke':
        move(strokes, find(strokes, op.target), op.index);
        break;
      case 'removeStroke':
        strokes.splice(strokes.indexOf(find(strokes, op.target)), 1);
        break;
      case 'setAutopaint': {
        const previous = paint.autopaint ?? DEFAULT_AUTOPAINT;
        if (op.patch.brush && !Object.keys(op.patch.brush).length) fail('patch.brush', 'Empty brush');
        paint.version = 2;
        paint.autopaint = { ...previous, ...op.patch, brush: { ...previous.brush, ...op.patch.brush } };
        break;
      }
    }
    if (['addSource', 'replaceSource', 'removeSource'].includes(op.op)) {
      pruneMedia(assets, pixels, sources, i);
    }
    if (strokes.reduce((n, s) => n + s.points.length, 0) > paintLimits.totalPoints) fail('points', 'Total point budget exceeded');
  }
  const result = JSON.stringify(doc);
  try {
    validate(result, blank);
  } catch (e) {
    if (!(e instanceof Problem)) throw e;
    throw new EditError(parsed.data.length - 1, 'paint', e.message, 'Reduce replay, brush size, density or embedded media.');
  }
  const live = new Set([...sources, ...strokes].map(item => item.id));
  return { json: result, refs: Object.fromEntries([...refs].filter(([, id]) => live.has(id))) };
}

export function paintPeriods(
  paint: Study['paint'], timing: { frames: number; durationMs: number }[],
  add: (id: string, field: string, period: number) => void
) {
  const warnings: string[] = [];
  for (const s of paint.strokes) {
    if (s.hidden || !s.opacity) continue;
    if (s.replay) {
      const pass = Math.max(1 / 30, s.points.at(-1).time) / s.speed + s.delay;
      add(s.id, 'path', pass * (s.direction === 'ping-pong' ? 2 : 1));
      const source = paint.assets.findIndex(a => a.id === s.assetId);
      const gif = timing[source];
      if (gif.frames > 1 && s.gifSpeed) add(s.id, 'gifSpeed', gif.durationMs / 1000 / s.gifSpeed);
    }
    if (s.replay || s.lifetime) warnings.push(s.name + ': ' + (s.lifetime ? 'marks fade' : 'passes accumulate'));
  }
  const a = paint.autopaint;
  if (a?.enabled && paint.assets.some(source => !source.retired)) {
    add('autopaint', 'slot', a.duration + a.pause);
    warnings.push('Seeded slots generate new gestures. A matching cadence does not restore the surface.');
  }
  return warnings;
}
