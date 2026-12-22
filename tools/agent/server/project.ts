import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { preflight } from '../catalog/preflight.ts';
import { aspects, Problem } from './files.ts';

const scalar = z.number().min(-10000).max(10000);
const motion = z
  .strictObject({
    type: z.literal('sine'),
    amplitude: scalar,
    speed: scalar,
    phase: scalar
  })
  .optional();
const name = z.string().min(1).max(180);
const layer = z.strictObject({
  id: z.uuid(),
  assetId: z.uuid(),
  name,
  x: scalar,
  y: scalar,
  rotation: scalar,
  scaleX: scalar,
  scaleY: scalar,
  symmetry: z.enum(['none', 'radial', 'quad', 'mirror-x', 'mirror-y']),
  radialSegments: z.int().min(1).max(64),
  opacity: z.number().min(0).max(1),
  blendMode: z.enum(['normal', 'screen']),
  motionX: motion,
  motionY: motion,
  motionScale: motion,
  motionRotation: motion
});
const schema = z.object({
  app: z.literal('slapchop'),
  version: z.literal(21),
  appMode: z.literal('symmetry'),
  canvasAspect: z.enum(aspects),
  canvasBg: z.string().regex(/^#[a-f0-9]{6}$/i),
  savedAt: z.iso.datetime(),
  layers: z.array(layer).max(16),
  assets: z.record(z.uuid(), z.strictObject({ name, type: z.literal('image/gif'), dataUrl: z.string() }))
});

// The studio loader fetches every asset. Only pass validated, self-contained projects to it.
export function validate(json: string, blank: string) {
  try {
    const doc = JSON.parse(json);
    const { layers, assets } = schema.parse(doc);
    const rest = (value: typeof doc) => {
      const { canvasBg, canvasAspect, savedAt, layers, assets, ...other } = value;
      z.uuid().parse(other.polygonLayers[0].id);
      delete other.polygonLayers[0].id;
      return other;
    };
    if (!isDeepStrictEqual(rest(doc), rest(JSON.parse(blank)))) throw Error();
    if (
      new Set(layers.map((l) => l.id)).size !== layers.length ||
      new Set(layers.map((l) => l.assetId)).size !== Object.keys(assets).length
    )
      throw Error();
    let pixels = 0;
    for (const key of new Set(layers.map((l) => l.assetId))) {
      const url = assets[key].dataUrl;
      const prefix = 'data:image/gif;base64,';
      const bytes = Buffer.from(url.slice(prefix.length), 'base64');
      if (prefix + bytes.toString('base64') !== url) throw Error();
      pixels += preflight(bytes);
      if (pixels > 48 * 1024 ** 2) throw Error();
    }
  } catch {
    throw new Problem(
      'Expected a v21 Symmetry study with default other modes and FX, up to 16 supported layers and 48 Mi decoded GIF pixels. See MCP.md.'
    );
  }
}
