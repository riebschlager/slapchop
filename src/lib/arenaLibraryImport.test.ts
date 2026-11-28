import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchBytes, ImportRemoteImagesOptions, RemoteImportResult } from './assetImport';
import { createIdbAssetRepository, type AssetRepository } from './assetRepository';
import { arenaImportCandidate, type ArenaImageBlock, type ArenaImportCandidate } from './arena';
import { importArenaToFolder, type ArenaImportDeps } from './arenaLibraryImport';
import { createLibraryDbOpener } from './libraryDb';
import { createVirtualFolderLibrary, type VirtualFolderLibrary } from './virtualFolders';

let assets: AssetRepository;
let library: VirtualFolderLibrary;

beforeEach(() => {
  const factory = new IDBFactory();
  const openDb = createLibraryDbOpener(() => factory);
  let nextId = 0;
  assets = createIdbAssetRepository({ openDb });
  library = createVirtualFolderLibrary({ openDb, assets, createId: () => `id-${++nextId}`, storage: {} });
});

function block(id: number): ArenaImageBlock {
  return {
    id,
    title: `Block ${id}`,
    state: 'available',
    original: { url: `https://d2w9rnfcy7mm78.cloudfront.net/${id}/original.gif`, contentType: 'image/gif', filename: null, width: null, height: null, bytes: 10 },
    thumbUrl: null,
    previewUrl: null,
    sourceUrl: id === 1 ? 'https://giphy.com/gifs/x' : null,
  };
}

const unusedFetch: FetchBytes = () => Promise.reject(new Error('network is faked by importImages'));

/** Stores one distinct blob per candidate; `fail` ids come back as network failures. */
function fakeImport(fail: number[] = []) {
  return vi.fn(async (candidates: readonly ArenaImportCandidate[], options: ImportRemoteImagesOptions<ArenaImportCandidate>) => {
    expect(options.allowedHosts).toContain('d2w9rnfcy7mm78.cloudfront.net');
    const results: RemoteImportResult<ArenaImportCandidate>[] = [];
    for (const candidate of candidates) {
      if (fail.includes(candidate.block.id)) {
        results.push({ kind: 'network', candidate, detail: 'offline' });
        continue;
      }
      const hash = await assets.put(new Blob([`gif-${candidate.block.id}`]), { mimeType: 'image/gif', animated: true, width: 4, height: 4 });
      results.push({ kind: 'ok', candidate, asset: { contentHash: hash, mimeType: 'image/gif', byteSize: 5, width: 4, height: 4, animated: true, frameCount: 3 } });
    }
    return results;
  });
}

function deps(importImages: ArenaImportDeps['importImages']): ArenaImportDeps {
  return { library, assets, fetchBytes: unusedFetch, importImages };
}

describe('importArenaToFolder', () => {
  it('creates a new folder and adds imported blocks with provenance, in selection order', async () => {
    const candidates = [arenaImportCandidate(block(1), 'textural-gifs'), arenaImportCandidate(block(2), 'other-channel')];
    const onFolder = vi.fn();
    const outcome = await importArenaToFolder(candidates, { kind: 'new', name: 'Picks' }, deps(fakeImport()), { signal: new AbortController().signal, onFolder });
    expect(onFolder).toHaveBeenCalledOnce();
    expect(outcome).toMatchObject({ added: 2, animated: 2, cancelled: false });
    expect(outcome.folder?.name).toBe('Picks');
    expect(outcome.folder?.items.map((item) => item.provenance)).toEqual([
      { provider: 'arena', blockId: '1', channelSlug: 'textural-gifs', title: 'Block 1', sourceUrl: 'https://giphy.com/gifs/x' },
      { provider: 'arena', blockId: '2', channelSlug: 'other-channel', title: 'Block 2', sourceUrl: null },
    ]);
  });

  it('does not download blocks the folder already holds', async () => {
    const folder = await library.create('Existing');
    await importArenaToFolder([arenaImportCandidate(block(1), 'a')], { kind: 'existing', folderId: folder.id }, deps(fakeImport()), { signal: new AbortController().signal });
    const importImages = fakeImport();
    const outcome = await importArenaToFolder(
      [arenaImportCandidate(block(1), 'a'), arenaImportCandidate(block(2), 'a')],
      { kind: 'existing', folderId: folder.id },
      deps(importImages),
      { signal: new AbortController().signal },
    );
    expect(importImages.mock.calls[0][0].map((c) => c.block.id)).toEqual([2]);
    expect(outcome).toMatchObject({ added: 1, alreadyInFolder: 1 });
  });

  it('reports per-item failures and keeps the successes', async () => {
    const outcome = await importArenaToFolder(
      [arenaImportCandidate(block(1), 'a'), arenaImportCandidate(block(2), 'a')],
      { kind: 'new', name: 'Partial' },
      deps(fakeImport([2])),
      { signal: new AbortController().signal },
    );
    expect(outcome.added).toBe(1);
    expect(outcome.results.map((r) => r.kind)).toEqual(['ok', 'network']);
  });

  it('removes a folder it created when cancelled', async () => {
    const controller = new AbortController();
    const importImages = vi.fn(async (candidates: readonly ArenaImportCandidate[]) => {
      controller.abort();
      return candidates.map((candidate): RemoteImportResult<ArenaImportCandidate> => ({ kind: 'aborted', candidate }));
    });
    const outcome = await importArenaToFolder([arenaImportCandidate(block(1), 'a')], { kind: 'new', name: 'Gone' }, deps(importImages), { signal: controller.signal });
    expect(outcome).toMatchObject({ cancelled: true, folder: null, added: 0 });
    expect(await library.list()).toEqual([]);
  });

  it('keeps an existing folder untouched when cancelled', async () => {
    const folder = await library.create('Keep');
    const controller = new AbortController();
    const importImages = vi.fn(async (candidates: readonly ArenaImportCandidate[]) => {
      controller.abort();
      return candidates.map((candidate): RemoteImportResult<ArenaImportCandidate> => ({ kind: 'aborted', candidate }));
    });
    const outcome = await importArenaToFolder([arenaImportCandidate(block(1), 'a')], { kind: 'existing', folderId: folder.id }, deps(importImages), { signal: controller.signal });
    expect(outcome.cancelled).toBe(true);
    expect(outcome.folder?.id).toBe(folder.id);
    expect((await library.list()).length).toBe(1);
  });

  it('removes unreferenced bytes when adding to the folder fails', async () => {
    const folder = await library.create('Target');
    let storedHash = '';
    const importImages = vi.fn(async (candidates: readonly ArenaImportCandidate[]) => {
      storedHash = await assets.put(new Blob(['orphan']), { mimeType: 'image/gif', animated: false });
      await library.delete(folder.id);
      return candidates.map((candidate): RemoteImportResult<ArenaImportCandidate> => ({
        kind: 'ok',
        candidate,
        asset: { contentHash: storedHash, mimeType: 'image/gif', byteSize: 6, width: 1, height: 1, animated: false, frameCount: 1 },
      }));
    });
    await expect(
      importArenaToFolder([arenaImportCandidate(block(1), 'a')], { kind: 'existing', folderId: folder.id }, deps(importImages), { signal: new AbortController().signal }),
    ).rejects.toThrow(/no longer exists/);
    expect(await assets.has(storedHash)).toBe(false);
  });

  it('rejects a missing target folder before downloading', async () => {
    const importImages = fakeImport();
    await expect(
      importArenaToFolder([arenaImportCandidate(block(1), 'a')], { kind: 'existing', folderId: 'nope' }, deps(importImages), { signal: new AbortController().signal }),
    ).rejects.toThrow(/no longer exists/);
    expect(importImages).not.toHaveBeenCalled();
  });
});
