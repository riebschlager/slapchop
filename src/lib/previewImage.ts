import { ARENA_ORIGINAL_HOSTS, type ArenaImageBlock } from './arena';
import { arenaThumbnailKind } from './arenaBrowse';
import { assetRepository } from './assetRepository';
import { downloadImage, MAX_CONCURRENT_DOWNLOADS } from './assetImport';
import { browseCache, originalKey } from './browseCache';
import { browserFetchBytes } from './browserFetchBytes';
import { createPreviewQueue } from './previewQueue';

export type PreviewSource = ArenaImageBlock | string;

async function makeStill(blob: Blob, signal: AbortSignal): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  try {
    signal.throwIfAborted();
    const { width, height } = bitmap;
    const side = Math.min(width, height);
    canvas.width = canvas.height = Math.min(side, 240);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No thumbnail canvas available.');
    context.drawImage(bitmap, (width - side) / 2, (height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((still) => still ? resolve(still) : reject(new Error('Thumbnail encoding failed.')), 'image/webp', 0.8);
    });
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

const encode = createPreviewQueue<Blob>(1);
const load = createPreviewQueue<{ original: Blob; still: Blob }>(MAX_CONCURRENT_DOWNLOADS);

async function readImage(source: PreviewSource, signal: AbortSignal, resized: boolean) {
  if (typeof source === 'string') {
    const asset = await assetRepository.get(source);
    if (!asset) throw new Error('Missing Library image.');
    return asset.blob;
  }
  const result = resized
    ? await downloadImage({ url: source.thumbUrl }, browserFetchBytes, ['images.are.na'], signal)
    : await downloadImage(source.original, browserFetchBytes, ARENA_ORIGINAL_HOSTS, signal);
  if (result.kind !== 'image') throw new Error('Preview unavailable.');
  return new Blob([result.bytes], { type: result.mimeType });
}

export async function lookupPreview(source: PreviewSource) {
  const cache = browseCache.scope(typeof source === 'string');
  const key = typeof source === 'string' ? source : await originalKey(cache.account, source);
  const still = await cache.get('still', key);
  return { key, cache, still };
}

export type PreviewLookup = Awaited<ReturnType<typeof lookupPreview>>;

export function loadPreview(source: PreviewSource, lookup: PreviewLookup, signal: AbortSignal, active: boolean) {
  const { key } = lookup;
  // A fresh interaction after Clear may cache again. Already queued work
  // keeps the scope it started with and cannot repopulate cleared storage.
  const cache = active ? browseCache.scope(typeof source === 'string') : lookup.cache;
  const remote = typeof source !== 'string';
  const resized = remote && !active && arenaThumbnailKind(source.thumbUrl) === 'light';
  const jobKey = resized ? 'resize:' + key : key;
  return load(jobKey, signal, active, async (jobSignal) => {
    const hit = remote && !resized ? await cache.get('original', key) : undefined;
    jobSignal.throwIfAborted();
    const original = hit ?? await readImage(source, jobSignal, resized);
    jobSignal.throwIfAborted();
    const still = lookup.still ?? await encode(jobKey, jobSignal, active, (s) => makeStill(original, s));
    jobSignal.throwIfAborted();
    if (!lookup.still) await cache.put('still', key, still);
    if (remote && !resized && !hit && original.type === 'image/gif' && !jobSignal.aborted) {
      await cache.put('original', key, original);
    }
    return { original, still };
  });
}
