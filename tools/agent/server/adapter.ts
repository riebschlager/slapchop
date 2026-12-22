import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { MotionConfig } from '../../../src/types.ts';
import { preflight } from '../catalog/preflight.ts';
import { aspects, id, Problem } from './files.ts';
import {
  color, copies, effects, layer, paramDefaults, params, validate, type Study, type StudyLayer
} from './project.ts';

const ref = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/);
const target = z.union([ref, z.uuid()]).describe('Layer UUID or a ref defined earlier in this batch');
const patch = layer.partial().extend({ symmetryParams: params.partial().optional() });
export const operations = z.array(z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('setCanvas'), aspect: z.enum(aspects).optional(), background: color.optional() }),
  z.strictObject({ op: z.literal('setEffects'), patch: effects.partial() }),
  z.strictObject({ op: z.literal('addLayer'), ref, assetId: id, patch: patch.optional() }),
  z.strictObject({ op: z.literal('duplicateLayer'), target, ref, patch: patch.optional() }),
  z.strictObject({ op: z.literal('setLayer'), target, patch }),
  z.strictObject({ op: z.literal('moveLayer'), target, index: z.int().min(0).max(15) }),
  z.strictObject({ op: z.literal('replaceAsset'), target, assetId: id }),
  z.strictObject({ op: z.literal('removeLayer'), target })
])).min(1).max(64);

const defaults = {
  x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, gifSpeed: 1, hidden: false,
  blendMode: 'normal', symmetry: 'none', radialSegments: 6
} as const;

export const capabilities = {
  editing: {
    operations: operations.element.options.map(o => o.shape.op.value),
    batch: '1–64 ordered operations. Target a UUID or earlier ref. addLayer and duplicateLayer append on top and require a unique ref (letter then up to 31 letters/digits/_/-). moveLayer index 0 is bottom. replaceAsset keeps settings.',
    assets: 'Catalog GIF by full SHA-256. Static PNG via v21 import only. Duplicate shares media. 16 layers, 256 copies including hidden, 48 Mi decoded pixels, 16 MiB project, 48 MiB source reads per batch.',
    example: [{ op: 'addLayer', ref: 'halo', assetId: '<sha256>', patch: { x: 300, symmetry: 'radial', radialSegments: 12 } },
      { op: 'duplicateLayer', target: 'halo', ref: 'echo', patch: { x: 390, opacity: 0.4 } }]
  },
  layer: {
    defaults,
    transform: 'x/y in design px from frame center, right/down positive. Clockwise rotation in degrees about image center. Each ±10000. scaleX/Y ±32 multiply source pixel dimensions directly, negative flips. Opacity 0–1. gifSpeed 0–10× (0 holds first frame). hidden skips drawing. Name 1–180 chars.',
    blendMode: layer.shape.blendMode.options,
    blend: 'Screen brightens on dark backgrounds, multiply darkens on light. Advanced blends and FX may differ across renderers.'
  },
  symmetry: {
    types: layer.shape.symmetry.options, symmetryParams: paramDefaults,
    placement: 'Modulate first, then copy around originX/Y (±10000 px). mirror-x reflects left/right, mirror-y up/down, quad both. radial rotates position AND image by 360/N per copy. Offset x/y for a ring. N=radialSegments (1–64, effective minimum 2).',
    params: 'Patch individual symmetryParams. spiralInstances 2–30, spiralAngleStep ±360° per copy, spiralGrowth 0.5–1.3 multiplies distance and size. wallpaperLattice p3/p6 triangle or p4m mirrored square grid, wallpaperCellSize 60–600 px, bounded footprint. poincareRings 1–8 staggered rings of N shrinking copies approach poincareRadius 100–900 px. voronoiCells 5–50 shards, voronoiSeed 1–999, voronoiPhaseVariation 0–1 spatial scatter.'
  },
  motion: {
    targets: 'motionX/Y ±2000 px, motionRotation ±1440°, motionScale ±16 added to BOTH scale magnitudes before sign, may flip through zero. No opacity motion or GIF phase. One complete config per target, none disables.',
    config: { type: 'sine', amplitude: 0.2, speed: 0.5, phase: 0 },
    timing: 'Add amplitude × sin(2π × speed × seconds + phase) to base. Speed 0–10 Hz independent of GIF playback. Phase ±2π radians, offset π for opposition. Noise uses a product of three waves at 1.5, 0.8, 2.2 times speed rad/s, long repeat 20π/speed. Speed zero holds phase.'
  },
  effects: {
    patch: 'setEffects requires enabled:true and individual *Enabled flags for visible FX. Initially disabled. See apply_edits for numeric limits. Motion configs as on layers.',
    controls: 'duotone maps shadows/highlights to hex colors. colorAdjust controls brightness, contrast, saturation and hueRotate (motionHueRotate). bloom softens. smudge displaces blocks in px (motionSmudgeAmount), stutter in fps. rgbSplit shifts channels in px (motionRgbSplitOffset). scanlines and noise add CRT texture. Angles clockwise degrees.',
    defaults: 'RGB 12 px at 0°, duotone #180033 → #00ffcc intensity 1, grain 0.15 speed 1, scanlines 360 opacity 0.25 speed 0.5, bloom strength 4 quality 3, color adjustments neutral, smudge 60 px at 8 fps. See get_project for current values.',
    example: { enabled: true, rgbSplitEnabled: true, rgbSplitOffset: 6, scanlinesEnabled: true, scanlinesSpeed: 0 }
  }
};

export class EditError extends Problem {
  details: { index: number; field: string; reason: string; recovery: string };

  constructor(index: number, field: string, reason: string, recovery = 'Correct this operation using describe_mode and retry the batch.') {
    super('operations[' + index + '].' + field + ': ' + reason + ' ' + recovery);
    this.details = { index, field, reason, recovery };
  }
}

function update(l: StudyLayer, changes: z.output<typeof patch>) {
  const { symmetryParams, ...values } = changes;
  Object.assign(l, values);
  if (symmetryParams) l.symmetryParams = { ...(l.symmetryParams ?? paramDefaults), ...symmetryParams };
}

// Work only on a fresh validated copy. No store, decoded image or history
// can be affected by an error while resolving refs or reading source bytes.
export async function edit(
  json: string, blank: string, ops: unknown, read: (id: string) => Promise<Buffer>
) {
  const parsed = operations.safeParse(ops);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new EditError(Number(issue.path[0] ?? 0), issue.path.slice(1).join('.') || 'op', issue.message);
  }
  const pixels = new Map<string, number>();
  const doc = validate(json, blank, pixels);
  const { layers, assets } = doc;
  const refs = new Map<string, string>();
  let totalRead = 0;

  async function resolve(hash: string, index: number) {
    try {
      const bytes = await read(hash);
      totalRead += bytes.length;
      if (totalRead > 48 * 1024 ** 2)
        throw new EditError(index, 'assetId', '48 MiB batch read limit', 'Use duplicateLayer for repeated media.');
      if (createHash('sha256').update(bytes).digest('hex') !== hash) throw Error();
      const decoded = preflight(bytes);
      const dataUrl = 'data:image/gif;base64,' + bytes.toString('base64');
      const key = Object.keys(assets).find(k => assets[k].dataUrl === dataUrl) ?? randomUUID();
      assets[key] ??= { name: hash.slice(0, 12) + '.gif', type: 'image/gif', dataUrl };
      pixels.set(key, decoded);
      return key;
    } catch (e) {
      if (e instanceof EditError) throw e;
      throw new EditError(index, 'assetId', e instanceof Problem ? e.message : 'Unavailable, invalid or stale GIF',
        'Reindex or select another current search_assets ID.');
    }
  }

  for (const [i, op] of parsed.data.entries()) {
    if ('patch' in op && op.patch && !Object.keys(op.patch).length && (op.op === 'setLayer' || op.op === 'setEffects'))
      throw new EditError(i, 'patch', 'Supply at least one field to edit');
    if ('ref' in op && refs.has(op.ref)) throw new EditError(i, 'ref', 'Duplicate ref', 'Choose a unique batch ref.');
    const pos = 'target' in op ? layers.findIndex(l => l.id === (refs.get(op.target) ?? op.target)) : -1;
    if ('target' in op && pos < 0) throw new EditError(i, 'target', 'Unknown or removed layer', 'Check get_project or use a preceding ref.');
    const l = layers[pos];
    switch (op.op) {
      case 'setCanvas':
        if (!op.aspect && !op.background) throw new EditError(i, 'aspect', 'Supply aspect or background');
        if (op.aspect) doc.canvasAspect = op.aspect;
        if (op.background) doc.canvasBg = op.background;
        break;
      case 'setEffects':
        Object.assign(doc.masterFx, op.patch);
        break;
      case 'addLayer':
      case 'duplicateLayer': {
        if (layers.length >= 16) throw new EditError(i, 'ref', '16 layer limit', 'Remove a layer first.');
        const id = randomUUID();
        const next = op.op === 'addLayer'
          ? { ...defaults, id, name: op.ref, assetId: await resolve(op.assetId, i) }
          : { ...l, id, name: op.ref };
        update(next, op.patch ?? {});
        refs.set(op.ref, id);
        layers.push(next);
        break;
      }
      case 'setLayer':
        update(l, op.patch);
        break;
      case 'moveLayer':
        if (op.index >= layers.length) throw new EditError(i, 'index', 'Index outside stack', 'Use 0 to ' + (layers.length - 1));
        layers.splice(pos, 1);
        layers.splice(op.index, 0, l);
        break;
      case 'replaceAsset':
        l.assetId = await resolve(op.assetId, i);
        break;
      case 'removeLayer':
        layers.splice(pos, 1);
        break;
    }
    const changed = ('ref' in op ? layers.at(-1) : l);
    if (changed && assets[changed.assetId].type === 'image/png' && changed.name.toLowerCase().endsWith('.gif'))
      throw new EditError(i, 'patch.name', 'PNG names ending in .gif trigger GIF decoding', 'Use a .png name.');
    if (layers.reduce((sum, item) => sum + copies(item), 0) > 256)
      throw new EditError(i, 'patch.symmetry', '256 copy limit', 'Reduce symmetry counts or remove layers.');
    if (['addLayer', 'replaceAsset', 'removeLayer'].includes(op.op)) {
      for (const key of Object.keys(assets)) {
        if (!layers.some(item => item.assetId === key)) delete assets[key];
      }
      if (Object.values(assets).reduce((sum, asset) => sum + asset.dataUrl.length, 0) > 16 * 1024 ** 2 ||
          Object.keys(assets).reduce((sum, key) => sum + (pixels.get(key) ?? 0), 0) > 48 * 1024 ** 2)
        throw new EditError(i, 'assetId', 'Media budget exceeded', 'Use smaller GIFs.');
    }
  }
  const result = JSON.stringify(doc);
  try {
    validate(result, blank);
  } catch (e) {
    if (!(e instanceof Problem)) throw e;
    throw new EditError(parsed.data.length - 1, 'assets', e.message, 'Reduce embedded media or layer count.');
  }
  return { json: result, refs: Object.fromEntries([...refs].filter(([, id]) => layers.some(l => l.id === id))) };
}

// Only runs on an already validated session snapshot. Use the studio's
// decoded timing (including minimum-delay normalization), never catalog data.
export function analyze(json: string, duration: number, timing: { frames: number; durationMs: number }[]) {
  const doc: Study = JSON.parse(json);
  const components: {
    id: string; field: string; period: number; cycles: number; matched: boolean;
    phase?: number; sourcePeriod?: number; speed?: number;
  }[] = [];
  const warnings: string[] = [];
  const fits = (cycles: number) => cycles >= 0.5 && Math.abs(cycles - Math.round(cycles)) < 1e-8;
  function add(id: string, field: string, period: number, extra = {}) {
    const cycles = duration / period;
    components.push({ id, field, period, cycles, matched: fits(cycles), ...extra });
  }
  function modulation(id: string, field: string, m?: MotionConfig) {
    if (!m?.speed || !m.amplitude || m.type === 'none') return;
    // Noise factors run at 15, 8 and 22 multiples of speed / 10 rad/s.
    add(id, field, (m.type === 'noise' ? 20 * Math.PI : 1) / m.speed, { phase: m.phase, speed: m.speed });
  }
  doc.layers.forEach((l, index) => {
    if (l.hidden || !l.opacity) return;
    const { frames, durationMs } = timing[index];
    const speed = l.gifSpeed ?? 1;
    if (frames > 1 && speed)
      add(l.id, 'gifSpeed', durationMs / 1000 / speed, { sourcePeriod: durationMs / 1000, speed });
    for (const key of ['motionX', 'motionY', 'motionRotation', 'motionScale'] as const)
      modulation(l.id, key, l[key]);
  });
  const fx = doc.masterFx;
  if (fx.enabled) {
    if (fx.rgbSplitEnabled) modulation('master', 'motionRgbSplitOffset', fx.motionRgbSplitOffset);
    if (fx.colorAdjustEnabled) modulation('master', 'motionHueRotate', fx.motionHueRotate);
    if (fx.smudgeEnabled) {
      modulation('master', 'motionSmudgeAmount', fx.motionSmudgeAmount);
      if (fx.smudgeSpeed) warnings.push('Moving smudge has no verified loop period.');
    }
    if (fx.noiseEnabled && fx.noiseAmount && fx.noiseSpeed) add('master', 'noiseSpeed', 100 / fx.noiseSpeed);
    if (fx.scanlinesEnabled && fx.scanlinesOpacity && fx.scanlinesSpeed)
      add('master', 'scanlinesSpeed', 1 / fx.scanlinesSpeed);
  }
  const compatible = !warnings.length && components.every(c => c.matched);
  let suggestedDuration: number | undefined;
  if (!compatible && !warnings.length) {
    const longest = Math.max(...components.map(c => c.period));
    for (let n = 1; n <= 1000 && n * longest <= 60; n++) {
      if (components.every(c => fits(n * longest / c.period))) {
        suggestedDuration = n * longest;
        break;
      }
    }
    warnings.push('Use whole cycles. For one GIF cycle set gifSpeed = sourcePeriod / duration.');
  }
  return { compatible, duration, components, suggestedDuration, warnings,
    caveat: 'Period check in seconds only. Inspect D − one frame, 0, one frame and D for visual jumps, source seams and floating-point boundaries.' };
}
