import { browseCache, originalKey } from './browseCache';
import type { VirtualFolder } from '../types';
import {
  importRemoteImages,
  type FetchBytes,
  type ImportProgress,
  type ImportRemoteImagesOptions,
  type RemoteImportResult,
} from './assetImport';
import type { AssetRepository } from './assetRepository';
import { ARENA_ORIGINAL_HOSTS, arenaFolderItem, type ArenaImportCandidate } from './arena';
import type { AddItemsResult, VirtualFolderLibrary } from './virtualFolders';

// Orchestrates "Add to folder" for a set of Are.na blocks: resolve the target
// folder, download through the provider-neutral import pipeline, then record
// the stored bytes in the folder. Dependencies are injected for tests.

export type FolderTarget = { kind: 'existing'; folderId: string } | { kind: 'new'; name: string };

export interface ArenaImportDeps {
  library: Pick<VirtualFolderLibrary, 'create' | 'get' | 'list' | 'addItems' | 'delete'>;
  assets: Pick<AssetRepository, 'remove'>;
  fetchBytes: FetchBytes;
  importImages?: ImportArenaImages;
}

export type ImportArenaImages = (
  candidates: readonly ArenaImportCandidate[],
  options: ImportRemoteImagesOptions<ArenaImportCandidate>,
) => Promise<RemoteImportResult<ArenaImportCandidate>[]>;

export interface ArenaImportOptions {
  signal: AbortSignal;
  onProgress?: (progress: ImportProgress<ArenaImportCandidate>) => void;
  /** Reports the folder as soon as it exists, so a Retry can target it even if this run fails. */
  onFolder?: (folder: VirtualFolder) => void;
}

export interface ArenaImportOutcome {
  /** Null only when a folder created by this run was removed again after cancellation. */
  folder: VirtualFolder | null;
  results: RemoteImportResult<ArenaImportCandidate>[];
  added: number;
  /** Blocks already in the target folder; not downloaded again. */
  alreadyInFolder: number;
  skipped: AddItemsResult['skipped'];
  /** Imported GIFs whose frame count is above 1. */
  animated: number;
  cancelled: boolean;
}

export async function importArenaToFolder(
  candidates: readonly ArenaImportCandidate[],
  target: FolderTarget,
  deps: ArenaImportDeps,
  options: ArenaImportOptions,
): Promise<ArenaImportOutcome> {
  const resume = browseCache.pause();
  try {
    return await importWhilePaused(candidates, target, deps, options);
  } finally {
    resume();
  }
}

async function importWhilePaused(
  candidates: readonly ArenaImportCandidate[],
  target: FolderTarget,
  deps: ArenaImportDeps,
  options: ArenaImportOptions,
): Promise<ArenaImportOutcome> {
  const cache = browseCache.scope();
  const cacheKeys = new Map<number, string>();
  const importImages: ImportArenaImages = deps.importImages ?? importRemoteImages;
  let folder: VirtualFolder;
  let createdHere = false;
  if (target.kind === 'new') {
    folder = await deps.library.create(target.name);
    createdHere = true;
  } else {
    const existing = await deps.library.get(target.folderId);
    if (!existing) throw new Error('That library folder no longer exists. Choose another folder.');
    folder = existing;
  }
  options.onFolder?.(folder);

  // Skip downloading blocks the folder already holds; addItems would only
  // drop them as duplicates after the bytes were fetched.
  const present = new Set(folder.items.flatMap((item) => (item.provenance ? [item.provenance.blockId] : [])));
  const pending = candidates.filter((candidate) => !present.has(String(candidate.block.id)));
  const alreadyInFolder = candidates.length - pending.length;

  const removeIfCreated = async () => {
    if (createdHere) await deps.library.delete(folder.id);
  };

  let results: RemoteImportResult<ArenaImportCandidate>[];
  try {
    results = await importImages(pending, {
      fetchBytes: deps.fetchBytes,
      readCached: async ({ block, url }) => {
        if (cache.account === null || block.original.url !== url) return;
        const key = await originalKey(cache.account, block);
        cacheKeys.set(block.id, key);
        return cache.get('original', key);
      },
      relieveQuota: browseCache.clear,
      allowedHosts: ARENA_ORIGINAL_HOSTS,
      signal: options.signal,
      onProgress: options.onProgress,
    });
  } catch (error) {
    // A storage failure: the pipeline already rolled back its own writes.
    if (createdHere && folder.items.length === 0) await deps.library.delete(folder.id);
    throw error;
  }

  if (options.signal.aborted) {
    // Cancel is all-or-nothing, including a folder this run created.
    await removeIfCreated();
    return { folder: createdHere ? null : folder, results, added: 0, alreadyInFolder, skipped: [], animated: 0, cancelled: true };
  }

  const ok = results.flatMap((result) => (result.kind === 'ok' ? [result] : []));
  if (ok.length === 0) {
    return { folder, results, added: 0, alreadyInFolder, skipped: [], animated: 0, cancelled: false };
  }

  let addResult: AddItemsResult;
  try {
    addResult = await deps.library.addItems(
      folder.id,
      ok.map((result) => arenaFolderItem(result.candidate.block, result.candidate.channelSlug, result.asset.contentHash)),
    );
  } catch (error) {
    // Don't leave downloaded bytes that no folder references.
    const folders = await deps.library.list();
    const referenced = new Set(folders.flatMap((f) => f.items.map((item) => item.contentHash)));
    for (const result of ok) {
      if (!referenced.has(result.asset.contentHash)) await deps.assets.remove(result.asset.contentHash);
    }
    throw error;
  }

  const addedHashes = new Set(addResult.added.map((item) => item.contentHash));
  const saved = new Map<string, string>();
  for (const { candidate, asset } of ok) {
    const key = cacheKeys.get(candidate.block.id);
    if (key && addedHashes.has(asset.contentHash)) saved.set(key, asset.contentHash);
  }
  await cache.linkSaved(saved);
  const animated = ok.filter((result) => addedHashes.has(result.asset.contentHash) && result.asset.frameCount !== null && result.asset.frameCount > 1).length;
  return {
    folder: addResult.folder,
    results,
    added: addResult.added.length,
    alreadyInFolder,
    skipped: addResult.skipped,
    animated,
    cancelled: false,
  };
}
