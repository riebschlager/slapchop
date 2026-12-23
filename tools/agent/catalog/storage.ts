import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, readdir, realpath, rename, writeFile, lstat } from 'node:fs/promises';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { AnalysisError, Analyzer, png } from './browser.ts';
import { preflight, maxBytes } from './preflight.ts';
import type { Manifest, Asset } from './types.ts';

const version = 1;
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export const validId = (id: string) => /^[0-9a-f]{64}$/.test(id);
const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\');
};
export async function atomic(path: string, data: Buffer | object) {
  const temp = path + '.' + randomUUID() + '.tmp';
  await writeFile(temp, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600
  });
  await rename(temp, path);
}
export async function json(path: string) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
export async function load(root: string): Promise<Manifest> {
  return validateManifest(await json(join(root, 'manifest.json')));
}

export function validateManifest(m: Manifest): Manifest {
  if (
    m?.version !== 1 ||
    !Array.isArray(m.assets) ||
    !m.assets.every((a: Asset) => validId(a.id) && Array.isArray(a.paths) && Array.isArray(a.aliases))
  )
    throw Error('Missing or incompatible manifest');
  return m;
}
export function preview(root: string, id: string, kind: 'sheet' | 'thumb') {
  if (!validId(id)) throw Error('Invalid asset ID');
  return join(root, id + '.' + kind + '.png');
}
export async function bytesAt(root: string, path: string, limit = maxBytes) {
  const full = resolve(root, path);
  if (!inside(root, full) || (await realpath(full)) !== full) throw Error('Unsafe source path');
  const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw Error('Oversized or nonregular file');
    const bytes = Buffer.alloc(info.size + 1);
    let n = 0;
    while (n < bytes.length) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n !== info.size) throw Error('File changed during read');
    return bytes.subarray(0, n);
  } finally {
    await file.close();
  }
}
export async function resolveAsset(root: string, asset: Asset) {
  root = await realpath(root);
  const errors = [];
  for (const path of asset.paths) {
    try {
      const bytes = await bytesAt(root, path);
      if (hash(bytes) === asset.id) return bytes;
      errors.push('Changed: ' + path);
    } catch (e) {
      errors.push(String(e));
    }
  }
  throw Error('Reindex missing or changed asset ' + asset.id + ' ' + errors.join(', '));
}

async function discover(root: string, folder: string, paths: Set<string>) {
  const full = resolve(root, folder);
  if (!inside(root, full) || (await realpath(full)) !== full) throw Error('Unsafe subfolder ' + folder);
  for (const entry of await readdir(full, { withFileTypes: true })) {
    const path = relative(root, join(full, entry.name));
    if (entry.isDirectory()) await discover(root, path, paths);
    else if (entry.isFile() && /\.gif$/i.test(path)) paths.add(path);
  }
}

// Poll metadata only. Cloud folders can drop native filesystem events.
export async function snapshot(source: string, folders: string[]) {
  const root = await realpath(source);
  const paths = new Set<string>();
  for (const folder of folders) await discover(root, folder, paths);
  const rows = [];
  for (const path of [...paths].sort()) {
    const info = await lstat(join(root, path));
    rows.push([path, info.size, info.mtimeMs, info.ctimeMs, info.ino]);
  }
  return hash(JSON.stringify(rows));
}

// Resolve existing ancestors before creating anything, including through symlinked parents.
async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (
      await lstat(path).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
      })
    )
      throw Error('Broken symlink');
    return resolve(await canonical(dirname(path)), relative(dirname(path), path));
  }
}

export async function index(
  source: string,
  dir: string,
  folders = ['.'],
  signal?: AbortSignal,
  onCheckpoint?: (id: string) => void,
  expectedSnapshot?: string
) {
  const root = await realpath(source),
    out = await canonical(resolve(dir));
  if (inside(root, out) || inside(out, root)) throw Error('Source and catalog must be separate');
  if (!folders.length || folders.some((f) => !f || isAbsolute(f))) throw Error('Expected relative folders');
  const paths = new Set<string>();
  for (const folder of folders) await discover(root, folder, paths);
  await mkdir(out, { recursive: true, mode: 0o700 });
  if ((await realpath(out)) !== out) throw Error('Unsafe catalog directory');
  const file = join(out, 'manifest.json');
  const saved = await json(file);
  const previous = saved === undefined ? undefined : validateManifest(saved);
  const key = hash(root);
  if (previous && previous.source !== key) throw Error('Catalog belongs to another source');
  if (
    !previous &&
    (await readdir(out)).some(
      (name) =>
        !/^([a-f0-9]{64}\.(thumb\.png|sheet\.png|analysis\.json)|manifest\.json)(\.[a-f0-9-]+\.tmp)?$/.test(
          name
        ) && !['.gitignore', '.DS_Store'].includes(name)
    )
  )
    throw Error('Choose a dedicated empty catalog directory');
  await writeFile(join(out, '.gitignore'), '*\n', { flag: 'wx' }).catch((e) => {
    if (e.code !== 'EEXIST') throw e;
  });
  const assets = new Map<string, Asset>();
  for (const asset of previous?.assets ?? []) assets.set(asset.id, { ...asset, paths: [] });
  const errors: Manifest['errors'] = [];
  const driver = new Analyzer();
  let analyzed = 0,
    reused = 0;
  try {
    for (const path of [...paths].sort()) {
      signal?.throwIfAborted();
      let bytes: Buffer;
      try {
        bytes = await bytesAt(root, path);
      } catch (e) {
        errors.push({ path, error: String(e) });
        continue;
      }
      const id = hash(bytes);
      const old = assets.get(id);
      const checkpoint = join(out, id + '.analysis.json');
      const asset: Asset = old ?? { id, bytes: bytes.length, aliases: [], paths: [], analyzer: version };
      if (!asset.paths.length) {
        const cached = await json(checkpoint);
        if (
          cached?.analyzer === version &&
          cached.id === id &&
          cached.measured &&
          (await present(preview(out, id, 'thumb'))) &&
          (await present(preview(out, id, 'sheet')))
        ) {
          asset.measured = cached.measured;
          delete asset.error;
          reused++;
        } else {
          delete asset.measured;
          delete asset.error;
          try {
            preflight(bytes);
          } catch (e) {
            asset.error = String(e);
          }
          if (!asset.error) {
            const result = await driver.analyze(bytes).catch((e) => {
              if (!(e instanceof AnalysisError)) throw e;
              asset.error = String(e).slice(0, 300);
            });
            if (result) {
              asset.measured = result.metrics;
              await atomic(preview(out, id, 'thumb'), png(result.thumb));
              await atomic(preview(out, id, 'sheet'), png(result.sheet));
              await atomic(checkpoint, { id, analyzer: version, measured: asset.measured });
              analyzed++;
              onCheckpoint?.(id);
            }
          }
        }
        asset.analyzer = version;
        assets.set(id, asset);
      }
      asset.paths.push(path);
      if (!asset.aliases.includes(path)) asset.aliases.push(path);
      if (asset.error) errors.push({ path, error: asset.error });
    }
    signal?.throwIfAborted();
    const manifest: Manifest = {
      version: 1,
      source: key,
      folders,
      assets: [...assets.values()].sort((a, b) => a.id.localeCompare(b.id)),
      errors
    };
    if (expectedSnapshot && (await snapshot(root, folders)) !== expectedSnapshot)
      throw Error('Source changed during indexing. Waiting for stable files.');
    await atomic(file, manifest);
    return {
      files: paths.size,
      analyzed,
      reused,
      missing: manifest.assets.filter((a) => !a.paths.length).length,
      errors
    };
  } finally {
    await driver.close();
  }
}

async function present(path: string) {
  try {
    const info = await lstat(path);
    return info.isFile() && info.size > 0;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return false;
  }
}
