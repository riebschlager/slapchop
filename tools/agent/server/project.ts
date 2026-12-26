import { validatePaint } from './paintSchema.ts';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Layer, MasterFxConfig, SymmetryParams } from '../../../src/types.ts';
import { preflight } from '../catalog/preflight.ts';
import { aspects, Problem } from './files.ts';

const range = (min: number, max: number) => z.number().min(min).max(max);
const count = (min: number, max: number) => z.int().min(min).max(max);
const fraction = range(0, 1);
const flag = z.boolean();
const position = range(-10000, 10000);
export const color = z.string().regex(/^#[a-f0-9]{6}$/i);
const motion = (max: number) => z.strictObject({
  type: z.enum(['sine', 'noise', 'none']),
  amplitude: range(-max, max),
  speed: range(0, 10),
  phase: range(-2 * Math.PI, 2 * Math.PI)
}).optional();
const name = z.string().min(1).max(180);
export const params = z.strictObject({
  originX: position, originY: position,
  spiralGrowth: range(0.5, 1.3), spiralAngleStep: range(-360, 360), spiralInstances: count(2, 30),
  wallpaperLattice: z.enum(['p3', 'p4m', 'p6']), wallpaperCellSize: range(60, 600),
  poincareRings: count(1, 8), poincareRadius: range(100, 900),
  voronoiCells: count(5, 50), voronoiSeed: count(1, 999), voronoiPhaseVariation: fraction
});
export const paramDefaults: SymmetryParams = {
  originX: 0, originY: 0,
  spiralGrowth: 0.85, spiralAngleStep: 25, spiralInstances: 10,
  wallpaperLattice: 'p6', wallpaperCellSize: 260,
  poincareRings: 4, poincareRadius: 480,
  voronoiCells: 16, voronoiSeed: 1, voronoiPhaseVariation: 0.4
};

export const layer = z.strictObject({
  name, x: position, y: position, rotation: position,
  scaleX: range(-32, 32), scaleY: range(-32, 32),
  symmetry: z.enum(['none', 'radial', 'quad', 'mirror-x', 'mirror-y', 'spiral', 'wallpaper', 'poincare', 'voronoi']),
  radialSegments: count(1, 64), symmetryParams: params.optional(),
  opacity: fraction, hidden: flag.optional(), gifSpeed: range(0, 10).optional(),
  blendMode: z.enum(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge',
    'color-burn', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity']),
  motionX: motion(2000), motionY: motion(2000), motionScale: motion(16), motionRotation: motion(1440)
});
const angle = range(0, 360);
export const effects = z.strictObject({
  enabled: flag,
  rgbSplitEnabled: flag, rgbSplitOffset: range(0, 50), rgbSplitAngle: angle,
  motionRgbSplitOffset: motion(50),
  duotoneEnabled: flag, duotoneShadowColor: color, duotoneHighlightColor: color, duotoneIntensity: fraction,
  noiseEnabled: flag, noiseAmount: range(0, 0.5), noiseSpeed: range(0, 5),
  scanlinesEnabled: flag, scanlinesCount: count(80, 720), scanlinesOpacity: fraction, scanlinesSpeed: range(0, 3),
  bloomEnabled: flag, bloomStrength: range(0, 15), bloomQuality: count(1, 4),
  colorAdjustEnabled: flag, brightness: range(-1, 1), contrast: range(-1, 1), saturation: range(-1, 1),
  hueRotate: angle, motionHueRotate: motion(360),
  smudgeEnabled: flag, smudgeAmount: range(0, 480), motionSmudgeAmount: motion(480),
  smudgeCellSize: range(2, 270), smudgeBitDepth: count(1, 8), smudgeSoftness: fraction, smudgeAngle: angle,
  smudgeFlow: fraction, smudgeCoverage: fraction, smudgeSmear: count(1, 8), smudgeSpeed: range(0, 5),
  smudgeStutter: range(0, 30), smudgeSeed: count(1, 999)
});
const schema = z.object({
  app: z.literal('slapchop'),
  version: z.literal(21),
  appMode: z.enum(['symmetry', 'gif-paint']),
  canvasAspect: z.enum(aspects),
  canvasBg: color,
  masterFx: effects,
  savedAt: z.iso.datetime(),
  layers: z.array(layer.extend({ id: z.uuid(), assetId: z.uuid() })).max(16),
  assets: z.record(z.uuid(), z.strictObject({ name, type: z.enum(['image/gif', 'image/png']), dataUrl: z.string() }))
});
export type StudyLayer = Omit<Layer, 'src' | 'gifData'> & { assetId: string };
export type Study = Omit<z.output<typeof schema>, 'layers' | 'masterFx'> & {
  paint: ReturnType<typeof validatePaint>;
  layers: StudyLayer[];
  masterFx: MasterFxConfig;
};

// Conservative upper bounds including hidden layers. Wallpaper fills a grid
// capped to 200 transforms in src/lib/motion.ts.
export function copies(l: StudyLayer) {
  const p = l.symmetryParams ?? paramDefaults;
  const n = Math.max(2, l.radialSegments);
  switch (l.symmetry) {
    case 'none': return 1;
    case 'quad': return 4;
    case 'radial': return n;
    case 'spiral': return p.spiralInstances;
    case 'wallpaper': return { p3: 147, p4m: 200, p6: 150 }[p.wallpaperLattice];
    case 'poincare': return 1 + n * p.poincareRings;
    case 'voronoi': return p.voronoiCells;
    default: return 2;
  }
}

// Reject APNG and compressed ancillary metadata. Chromium performs the
// actual decode on the disposable page before a transaction commits.
function pngPixels(data: Buffer) {
  if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error();
  const w = data.readUInt32BE(16), h = data.readUInt32BE(20);
  if (!w || !h || Math.max(w, h) > 2048) throw Error();
  let seenImage = false;
  for (let p = 8, chunks = 0; p + 12 <= data.length && ++chunks <= 4096;) {
    const size = data.readUInt32BE(p);
    const kind = data.toString('latin1', p + 4, p + 8);
    if (p === 8 ? kind !== 'IHDR' || size !== 13 : !['PLTE', 'IDAT', 'IEND', 'tRNS', 'pHYs', 'sRGB', 'gAMA', 'cHRM'].includes(kind))
      throw Error();
    p += size + 12;
    if (kind === 'IDAT') seenImage = true;
    if (kind === 'IEND') {
      if (!seenImage || size || p !== data.length) throw Error();
      return w * h;
    }
  }
  throw Error();
}

// The studio loader fetches every asset. Only pass validated, self-contained projects to it.
export function validate(json: string, blank: string, mediaPixels?: Map<string, number>): Study {
  try {
    if (Buffer.byteLength(json) > 16 * 1024 ** 2) throw Error();
    const doc = JSON.parse(json);
    const { layers, assets, appMode } = schema.parse(doc);
    const paint = appMode === 'gif-paint' ? validatePaint(doc.paint) : undefined;
    if (paint && (layers.length || Object.values(assets).some(a => a.type !== 'image/gif'))) throw Error();
    const media = new Set((paint ? paint.assets : layers).map(item => item.assetId));
    if (Object.keys(doc.assets).length !== Object.keys(assets).length) throw Error();
    for (const l of layers) {
      const a = assets[l.assetId];
      if (a.type === 'image/png' && [a.name, l.name].some(n => n.toLowerCase().endsWith('.gif')))
        throw Error();
    }
    const rest = (value: typeof doc) => {
      const { canvasBg, canvasAspect, masterFx, savedAt, layers, assets, ...other } = value;
      if (paint) {
        delete other.paint;
        delete other.appMode;
      }
      z.uuid().parse(other.polygonLayers[0].id);
      other.polygonLayers = other.polygonLayers.map((polygon, index) => index ? polygon : { ...polygon, id: '' });
      return other;
    };
    if (!Array.isArray(doc.polygonLayers) || !isDeepStrictEqual(rest(doc), rest(JSON.parse(blank)))) throw Error();
    if (
      new Set(layers.map((l) => l.id)).size !== layers.length ||
      media.size !== Object.keys(assets).length ||
      layers.reduce((sum, l) => sum + copies(l), 0) > 256
    ) throw Error();
    let pixels = 0;
    for (const key of media) {
      const { type, dataUrl } = assets[key];
      const prefix = 'data:' + type + ';base64,';
      const bytes = Buffer.from(dataUrl.slice(prefix.length), 'base64');
      if (prefix + bytes.toString('base64') !== dataUrl) throw Error();
      const size = type === 'image/gif' ? preflight(bytes) : pngPixels(bytes);
      mediaPixels?.set(key, size);
      pixels += size;
      if (pixels > 48 * 1024 ** 2) throw Error();
    }
    return doc;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(
      'Expected a v21 Symmetry or GIF Paint study with default other modes, 16 MiB and 48 Mi decoded pixels. Check references, path and replay limits. See MCP.md.'
    );
  }
}
