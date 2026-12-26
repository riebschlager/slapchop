import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { preflight } from '../catalog/preflight.ts';
import { Problem } from './files.ts';
import type { Study } from './project.ts';

export const ref = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/);
export class EditError extends Problem {
  details: { index: number; field: string; reason: string; recovery: string };

  constructor(index: number, field: string, reason: string, recovery = 'Correct this operation using describe_mode and retry the batch.') {
    super('operations[' + index + '].' + field + ': ' + reason + ' ' + recovery);
    this.details = { index, field, reason, recovery };
  }
}

export function resolver(assets: Study['assets'], pixels: Map<string, number>, read: (id: string) => Promise<Buffer>) {
  let totalRead = 0;

  return async function resolve(hash: string, index: number) {
    try {
      const bytes = await read(hash);
      totalRead += bytes.length;
      if (totalRead > 48 * 1024 ** 2)
        throw new EditError(index, 'assetId', '48 MiB batch read limit', 'Reuse existing media.');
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
}

// Source slots and layers both reference embedded media by document UUID.
export function pruneMedia(
  assets: Study['assets'], pixels: Map<string, number>, uses: { assetId: string }[], index: number
) {
  const live = new Set(uses.map(item => item.assetId));
  for (const key of Object.keys(assets)) if (!live.has(key)) delete assets[key];
  if (Object.values(assets).reduce((sum, asset) => sum + asset.dataUrl.length, 0) > 16 * 1024 ** 2 ||
      Object.keys(assets).reduce((sum, key) => sum + pixels.get(key), 0) > 48 * 1024 ** 2)
    throw new EditError(index, 'assetId', 'Media budget exceeded', 'Use smaller GIFs.');
}
