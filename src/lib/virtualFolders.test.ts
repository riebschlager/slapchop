import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VirtualFolder, VirtualFolderItemProvenance } from '../types';
import { createIdbAssetRepository, type AssetRepository } from './assetRepository';
import { createLibraryDbOpener, FOLDER_STORE } from './libraryDb';
import { createVirtualFolderLibrary, sanitizeFilename, type VirtualFolderLibrary } from './virtualFolders';

let factory: IDBFactory;
let assets: AssetRepository;
let library: VirtualFolderLibrary;
let persist: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
let changes: VirtualFolder[][];

beforeEach(() => {
  factory = new IDBFactory();
  const openDb = createLibraryDbOpener(() => factory);
  let clock = 0;
  let nextId = 0;
  persist = vi.fn(async () => true);
  changes = [];
  assets = createIdbAssetRepository({ openDb, now: () => clock });
  library = createVirtualFolderLibrary({
    openDb,
    assets,
    now: () => ++clock,
    createId: () => `id-${++nextId}`,
    storage: { persist },
    onChange: (folders) => changes.push(folders),
  });
});

async function storeImage(text: string, mimeType: 'image/gif' | 'image/png' = 'image/png', animated = false): Promise<string> {
  return assets.put(new Blob([new TextEncoder().encode(text)]), { mimeType, width: 8, height: 6, animated });
}

function arena(blockId: string): VirtualFolderItemProvenance {
  return { provider: 'arena', blockId, channelSlug: 'textural-gifs', title: `Block ${blockId}`, sourceUrl: null };
}

describe('folder CRUD', () => {
  it('creates, lists in creation order, renames, and deletes folders', async () => {
    const a = await library.create('  Textures  ');
    const b = await library.create('Skies');
    expect(a.name).toBe('Textures');
    expect((await library.list()).map((folder) => folder.id)).toEqual([a.id, b.id]);

    const renamed = await library.rename(a.id, 'Wallpapers');
    expect(renamed.name).toBe('Wallpapers');
    expect(renamed.updatedAt).toBeGreaterThan(a.updatedAt);
    expect((await library.get(a.id))?.name).toBe('Wallpapers');

    await library.delete(b.id);
    expect(await library.get(b.id)).toBeNull();
    expect((await library.list()).map((folder) => folder.name)).toEqual(['Wallpapers']);
  });

  it('rejects empty names and unknown folders', async () => {
    await expect(library.create(' \n\t ')).rejects.toThrow(/empty/);
    await expect(library.rename('missing', 'x')).rejects.toThrow(/no longer exists/);
    await expect(library.delete('missing')).rejects.toThrow(/no longer exists/);
  });

  it('requests persistent storage once, when the first folder is created', async () => {
    await library.create('One');
    await library.create('Two');
    expect(persist).toHaveBeenCalledOnce();
  });

  it('pushes the committed folder list to onChange after each mutation', async () => {
    const folder = await library.create('One');
    await library.rename(folder.id, 'Uno');
    expect(changes.map((list) => list.map((f) => f.name))).toEqual([['One'], ['Uno']]);
  });

  it('serializes concurrent mutations', async () => {
    const created = await Promise.all(['A', 'B', 'C'].map((name) => library.create(name)));
    expect(new Set(created.map((folder) => folder.id)).size).toBe(3);
    expect(persist).toHaveBeenCalledOnce();
    expect(await library.list()).toHaveLength(3);
  });
});

describe('addItems', () => {
  it('takes type, size, and animation from the stored asset', async () => {
    const folder = await library.create('GIFs');
    const hash = await storeImage('gif-bytes', 'image/gif', true);
    const { added } = await library.addItems(folder.id, [{ contentHash: hash, name: 'spin', provenance: arena('1') }]);
    expect(added).toEqual([
      { id: expect.any(String), contentHash: hash, name: 'spin', mimeType: 'image/gif', width: 8, height: 6, animated: true, provenance: arena('1') },
    ]);
  });

  it('dedupes by content hash and by provenance block id, including within one batch', async () => {
    const folder = await library.create('Mixed');
    const h1 = await storeImage('one');
    const h2 = await storeImage('two');
    const h3 = await storeImage('three');

    const first = await library.addItems(folder.id, [
      { contentHash: h1, name: 'one', provenance: arena('100') },
      { contentHash: h1, name: 'one again' },
      { contentHash: h2, name: 'two', provenance: arena('100') },
    ]);
    expect(first.added.map((item) => item.name)).toEqual(['one']);
    expect(first.skipped.map((skip) => skip.reason)).toEqual(['duplicateContent', 'duplicateSource']);

    const second = await library.addItems(folder.id, [
      { contentHash: h1, name: 'one', provenance: arena('200') },
      { contentHash: h3, name: 'three', provenance: arena('100') },
      { contentHash: h2, name: 'two', provenance: arena('300') },
    ]);
    expect(second.skipped.map((skip) => skip.reason)).toEqual(['duplicateContent', 'duplicateSource']);
    expect(second.folder.items.map((item) => item.name)).toEqual(['one', 'two']);
  });

  it('allows the same image in different folders', async () => {
    const a = await library.create('A');
    const b = await library.create('B');
    const hash = await storeImage('shared');
    await library.addItems(a.id, [{ contentHash: hash, name: 'shared', provenance: arena('1') }]);
    const result = await library.addItems(b.id, [{ contentHash: hash, name: 'shared', provenance: arena('1') }]);
    expect(result.added).toHaveLength(1);
  });

  it('skips items whose bytes are not in the repository', async () => {
    const folder = await library.create('A');
    const result = await library.addItems(folder.id, [{ contentHash: 'f'.repeat(64), name: 'ghost' }]);
    expect(result.added).toEqual([]);
    expect(result.skipped).toEqual([{ item: { contentHash: 'f'.repeat(64), name: 'ghost' }, reason: 'missingAsset' }]);
  });
});

describe('garbage collection', () => {
  it('deleting a folder removes only blobs no other folder references', async () => {
    const a = await library.create('A');
    const b = await library.create('B');
    const shared = await storeImage('shared');
    const onlyA = await storeImage('only-a');
    await library.addItems(a.id, [
      { contentHash: shared, name: 'shared' },
      { contentHash: onlyA, name: 'only a' },
    ]);
    await library.addItems(b.id, [{ contentHash: shared, name: 'shared' }]);

    await library.delete(a.id);
    expect(await assets.has(shared)).toBe(true);
    expect(await assets.has(onlyA)).toBe(false);

    await library.delete(b.id);
    expect(await assets.has(shared)).toBe(false);
    expect(await assets.usage()).toEqual({ count: 0, bytes: 0 });
  });

  it('removing an item collects its blob unless another folder still uses it', async () => {
    const a = await library.create('A');
    const b = await library.create('B');
    const shared = await storeImage('shared');
    const solo = await storeImage('solo');
    const { added } = await library.addItems(a.id, [
      { contentHash: shared, name: 'shared' },
      { contentHash: solo, name: 'solo' },
    ]);
    await library.addItems(b.id, [{ contentHash: shared, name: 'shared' }]);

    const afterSolo = await library.removeItem(a.id, added[1].id);
    expect(afterSolo.items.map((item) => item.name)).toEqual(['shared']);
    expect(await assets.has(solo)).toBe(false);

    await library.removeItem(a.id, added[0].id);
    expect(await assets.has(shared)).toBe(true);
    await expect(library.removeItem(a.id, added[0].id)).rejects.toThrow(/not in library folder/);
  });
});

describe('reorder', () => {
  it('applies a permutation and rejects anything else', async () => {
    const folder = await library.create('A');
    const hashes = await Promise.all(['x', 'y', 'z'].map((text) => storeImage(text)));
    const { added } = await library.addItems(
      folder.id,
      hashes.map((contentHash, i) => ({ contentHash, name: `item ${i}` })),
    );
    const [x, y, z] = added.map((item) => item.id);

    const reordered = await library.reorder(folder.id, [z, x, y]);
    expect(reordered.items.map((item) => item.name)).toEqual(['item 2', 'item 0', 'item 1']);

    await expect(library.reorder(folder.id, [z, x])).rejects.toThrow(/exactly once/);
    await expect(library.reorder(folder.id, [z, z, x])).rejects.toThrow(/exactly once/);
    await expect(library.reorder(folder.id, [z, x, 'other'])).rejects.toThrow(/not in library folder/);
    // A rejected reorder leaves the stored order untouched.
    expect((await library.get(folder.id))?.items.map((item) => item.id)).toEqual([z, x, y]);
  });
});

describe('folderToFiles', () => {
  it('returns files in folder order with sanitized, unique names and the stored bytes', async () => {
    const folder = await library.create('A');
    const gif = await storeImage('GIF89a-fake', 'image/gif', true);
    const png = await storeImage('png-fake');
    const png2 = await storeImage('png-fake-2');
    const { added } = await library.addItems(folder.id, [
      { contentHash: gif, name: '../../etc/passwd' },
      { contentHash: png, name: 'photo.JPEG' },
      { contentHash: png2, name: 'photo' },
    ]);
    await library.reorder(folder.id, [added[1].id, added[0].id, added[2].id]);

    const files = await library.folderToFiles(folder.id);
    expect(files.map((file) => file.name)).toEqual(['photo.png', 'etc passwd.gif', 'photo (2).png']);
    expect(files.map((file) => file.type)).toEqual(['image/png', 'image/gif', 'image/png']);
    expect(await files[1].text()).toBe('GIF89a-fake');
  });

  it('pairs each item with its own file from one manifest read', async () => {
    const folder = await library.create('Pairs');
    const gif = await storeImage('GIF89a-pair', 'image/gif', true);
    const png = await storeImage('png-pair');
    const { added } = await library.addItems(folder.id, [
      { contentHash: png, name: 'still' },
      { contentHash: gif, name: 'loop' },
    ]);
    await library.reorder(folder.id, [added[1].id, added[0].id]);

    const { folder: read, entries } = await library.folderToEntries(folder.id);
    expect(read.name).toBe('Pairs');
    expect(entries.map(({ item }) => item.id)).toEqual([added[1].id, added[0].id]);
    expect(entries.map(({ item, file }) => [item.contentHash, file.name, file.type])).toEqual([
      [gif, 'loop.gif', 'image/gif'],
      [png, 'still.png', 'image/png'],
    ]);
    expect(await entries[0].file.text()).toBe('GIF89a-pair');
  });

  it('fails loudly when a referenced blob is missing', async () => {
    const folder = await library.create('Broken');
    const hash = await storeImage('gone');
    await library.addItems(folder.id, [{ contentHash: hash, name: 'gone' }]);
    await assets.remove(hash);
    await expect(library.folderToFiles(folder.id)).rejects.toThrow(/"gone" in library folder "Broken" is missing/);
    await expect(library.folderToEntries(folder.id)).rejects.toThrow(/"gone" in library folder "Broken" is missing/);
  });
});

describe('sanitizeFilename', () => {
  it.each([
    ['a/b\\c', 'image/png', 'a b c.png'],
    ['line\nbreak\u0000tab\t', 'image/png', 'linebreaktab.png'],
    ['‮gnp.exe', 'image/gif', 'gnp.exe.gif'],
    ['...hidden', 'image/webp', 'hidden.webp'],
    ['clip.gif', 'image/gif', 'clip.gif'],
    ['clip.gif', 'image/webp', 'clip.webp'],
    ['  ', 'image/jpeg', 'fallback.jpg'],
    ['x'.repeat(300), 'image/png', `${'x'.repeat(100)}.png`],
  ] as const)('%j as %s → %j', (name, mime, expected) => {
    const result = sanitizeFilename(name, mime, 'fallback');
    expect(result).toBe(expected);
    expect([...result].some((char) => char === '/' || char === '\\' || char.charCodeAt(0) < 0x20)).toBe(false);
  });
});

describe('stored record validation', () => {
  it('refuses to read a corrupt manifest instead of returning a partial folder', async () => {
    const folder = await library.create('A');
    const db = await createLibraryDbOpener(() => factory)();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(FOLDER_STORE, 'readwrite');
      tx.objectStore(FOLDER_STORE).put({ ...folder, items: [{ id: 'x', contentHash: 'nope' }] });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await expect(library.get(folder.id)).rejects.toThrow(/corrupt/);
  });
});
