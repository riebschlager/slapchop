import { CANVAS_ASPECTS } from '../../../src/lib/canvasSize.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, stat, realpath, open, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { bytesAt, preview, resolveAsset, validateManifest } from '../catalog/storage.ts';
import { preflight } from '../catalog/preflight.ts';
import { validateOverrides, notes as validateNotes } from '../catalog/vision.ts';

export class Problem extends Error {}
export const stem = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
export const id = z.string().regex(/^[a-f0-9]{64}$/);
export const filename = z.string().regex(/^[A-Za-z0-9_-]{1,80}\.slapchop$/);
export const aspects = CANVAS_ASPECTS;
const max = 16 * 1024 ** 2;

const number = z.number();
const metrics = z.strictObject({
  width: number,
  height: number,
  aspect: number,
  frames: z.int().min(2).max(600),
  delays: z.array(number).max(600),
  duration: number,
  samples: z.array(z.strictObject({ index: number, ms: number })).max(12),
  thumb: number,
  transparent: z.boolean(),
  coverage: number,
  bounds: z.array(number).length(4).nullable(),
  center: z.array(number).length(2).nullable(),
  palette: z
    .array(
      z.strictObject({
        hex: z.string().regex(/^#[a-f0-9]{6}$/i),
        share: number
      })
    )
    .max(16),
  luminance: number.nullable(),
  saturation: number.nullable(),
  density: number,
  motion: number,
  activity: z.array(number).max(16),
  peak: number,
  variation: number,
  wrap: number,
  normal: number,
  discontinuity: z.boolean()
});

async function root(path: string) {
  const canonical = await realpath(path);
  if (!(await stat(canonical)).isDirectory()) throw new Problem('Expected a directory');
  if (canonical !== resolve(path)) throw new Problem('Use canonical directories without symlinks');
  return canonical;
}

export async function files(env = process.env) {
  const source = env.SLAP_SOURCE && (await root(env.SLAP_SOURCE));
  const catalog = env.SLAP_CATALOG && (await root(env.SLAP_CATALOG));
  if (!!source !== !!catalog) throw new Problem('Set SLAP_SOURCE and SLAP_CATALOG together');
  const output = resolve(env.SLAP_OUTPUT || 'tmp/projects');
  const imports = env.SLAP_IMPORT && (await root(env.SLAP_IMPORT));
  const roots = [source, catalog, output, imports].filter(Boolean);
  for (const [i, a] of roots.entries()) {
    for (const b of roots.slice(i + 1)) {
      const outside = (path: string) => path === '..' || path.startsWith('..' + sep) || isAbsolute(path);
      if (!outside(relative(a, b)) || !outside(relative(b, a))) {
        throw new Problem('Keep source, catalog, import and output directories separate');
      }
    }
  }
  const parent = resolve(output, '..');
  if (!env.SLAP_OUTPUT) await mkdir(parent, { recursive: true, mode: 0o700 });
  await root(parent);
  await mkdir(output, { recursive: true, mode: 0o700 });
  await root(output);
  async function library() {
    if (!source) throw new Problem('Configure SLAP_SOURCE and SLAP_CATALOG, then restart');
    const json = async (name: string) => JSON.parse((await bytesAt(catalog, name, max)).toString());
    const manifest = validateManifest(await json('manifest.json'));
    if (manifest.source !== createHash('sha256').update(source).digest('hex'))
      throw new Problem('Catalog source mismatch');
    const notes = validateOverrides(
      await json('overrides.json').catch((e) => {
        if (e.code === 'ENOENT') return {};
        throw e;
      })
    );
    for (const asset of manifest.assets) {
      if (asset.vision) validateNotes(asset.vision.notes);
      if (asset.measured) metrics.parse(asset.measured);
      z.array(z.string().max(1024)).max(256).parse(asset.paths);
      z.array(z.string().max(1024)).max(256).parse(asset.aliases);
    }
    const assets = manifest.assets.filter((a) => a.measured && a.paths.length);
    async function verified(key: string) {
      const asset = assets.find((a) => a.id === key);
      if (
        !asset ||
        asset.paths.some((p) => isAbsolute(p) || p.split('/').includes('..') || !/\.gif$/i.test(p))
      )
        throw new Problem('Unknown or unsafe asset');
      try {
        if ((await realpath(source)) !== source) throw Error();
        const bytes = await resolveAsset(source, asset);
        preflight(bytes);
        return { asset, bytes };
      } catch {
        throw new Problem('Missing or changed GIF ' + key + '. Reindex the catalog.');
      }
    }
    return {
      assets,
      notes,
      stats: {
        available: true,
        searchable: assets.length,
        excluded: manifest.assets.length - assets.length,
        manual: assets.filter((a) => notes[a.id]).length,
        automated: assets.filter((a) => a.vision).length
      },
      verify: async (key: string) => (await verified(key)).asset,
      bytes: async (key: string) => (await verified(key)).bytes,
      image: (key: string, kind: 'sheet' | 'thumb') =>
        bytesAt(catalog, preview(catalog, key, kind), 2 * 1024 ** 2)
    };
  }
  return {
    library,
    async stats() {
      if (!source) return { available: false, reason: 'Set SLAP_SOURCE and SLAP_CATALOG' };
      return (await library()).stats;
    },
    async read(name: string, imported: boolean) {
      const dir = imported ? imports : output;
      if (!dir) throw new Problem('Set SLAP_IMPORT for external projects');
      try {
        return (await bytesAt(dir, filename.parse(name), max)).toString();
      } catch {
        throw new Problem('Missing, unsafe or oversized project. Check filename and directory.');
      }
    },
    async write(prefix: string, data: string | Buffer, animation?: 'gif' | 'webm', signal?: AbortSignal) {
      const limit = animation ? 32 * 1024 ** 2 : max;
      if (Buffer.byteLength(data) > limit || (await realpath(output)) !== output)
        throw new Problem('Unsafe output or file too large');
      const extension = animation ? z.enum(['gif', 'webm']).parse(animation)
        : typeof data === 'string' ? 'slapchop' : 'png';
      const name = stem.parse(prefix) + '-' + randomUUID() + '.' + extension;
      const path = join(output, name);
      signal?.throwIfAborted();
      const file = await open(path, 'wx', 0o600);
      try {
        try {
          await file.writeFile(data, { signal });
        } finally {
          await file.close();
        }
        signal?.throwIfAborted();
        return name;
      } catch (error) {
        if (await realpath(output) === output) await unlink(path);
        throw error;
      }
    }
  };
}
