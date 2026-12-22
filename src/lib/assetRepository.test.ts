import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createIdbAssetRepository,
  extensionForMimeType,
  requestPersistentStorage,
  sha256Hex,
  type AssetRepository,
} from './assetRepository';
import { createLibraryDbOpener } from './libraryDb';

// SHA-256("abc"), from FIPS 180-2.
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

let repository: AssetRepository;
let clock: number;

beforeEach(() => {
  // A fresh in-memory IndexedDB per test keeps cases isolated.
  const factory = new IDBFactory();
  clock = 1_000;
  repository = createIdbAssetRepository({ openDb: createLibraryDbOpener(() => factory), now: () => clock });
});

function blobOf(text: string, type = 'image/png'): Blob {
  return new Blob([new TextEncoder().encode(text)], { type });
}

describe('sha256Hex', () => {
  it('matches the reference digest', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(ABC_SHA256);
  });
});

describe('createIdbAssetRepository', () => {
  it('stores bytes under their SHA-256 hash and reads them back', async () => {
    const hash = await repository.put(blobOf('abc'), { mimeType: 'image/png', width: 4, height: 3, animated: false });
    expect(hash).toBe(ABC_SHA256);
    expect(await repository.has(hash)).toBe(true);

    const stored = await repository.get(hash);
    expect(stored?.meta).toEqual({ mimeType: 'image/png', byteSize: 3, width: 4, height: 3, animated: false, importedAt: 1_000 });
    expect(stored?.blob.type).toBe('image/png');
    expect(new TextDecoder().decode(await stored?.blob.arrayBuffer())).toBe('abc');
  });

  it('deduplicates identical bytes and keeps the first record', async () => {
    const first = await repository.put(blobOf('abc'), { mimeType: 'image/gif', animated: true });
    clock = 2_000;
    const second = await repository.put(blobOf('abc'), { mimeType: 'image/gif', animated: true });
    expect(second).toBe(first);
    expect((await repository.getMeta(first))?.importedAt).toBe(1_000);
    expect(await repository.usage()).toEqual({ count: 1, bytes: 3 });
  });

  it('reports usage across records and after removal', async () => {
    const a = await repository.put(blobOf('abc'), { mimeType: 'image/png', animated: false });
    const b = await repository.put(blobOf('hello'), { mimeType: 'image/jpeg', animated: false });
    const sizes = new Map<string, number>();
    expect(await repository.usage((hash, bytes) => sizes.set(hash, bytes))).toEqual({ count: 2, bytes: 8 });
    expect(sizes).toEqual(new Map([[a, 3], [b, 5]]));

    await repository.remove(a);
    expect(await repository.has(a)).toBe(false);
    expect(await repository.get(a)).toBeNull();
    expect(await repository.usage()).toEqual({ count: 1, bytes: 5 });
  });

  it('returns null for unknown hashes and rejects malformed ones', async () => {
    expect(await repository.get('0'.repeat(64))).toBeNull();
    await expect(repository.has('not-a-hash')).rejects.toThrow(/SHA-256/);
    await expect(repository.remove(ABC_SHA256.toUpperCase())).rejects.toThrow(/SHA-256/);
  });

  it('rejects unsupported MIME types and invalid dimensions', async () => {
    await expect(
      repository.put(blobOf('abc'), { mimeType: 'image/svg+xml' as never, animated: false }),
    ).rejects.toThrow(/Unsupported/);
    await expect(repository.put(blobOf('abc'), { mimeType: 'image/png', width: 0, animated: false })).rejects.toThrow(
      /positive integers/,
    );
    expect(await repository.usage()).toEqual({ count: 0, bytes: 0 });
  });
});

describe('extensionForMimeType', () => {
  it('maps each supported type', () => {
    expect(extensionForMimeType('image/gif')).toBe('gif');
    expect(extensionForMimeType('image/png')).toBe('png');
    expect(extensionForMimeType('image/jpeg')).toBe('jpg');
    expect(extensionForMimeType('image/webp')).toBe('webp');
  });
});

describe('requestPersistentStorage', () => {
  it('returns null when the API is unavailable', async () => {
    expect(await requestPersistentStorage(undefined)).toBeNull();
    expect(await requestPersistentStorage({})).toBeNull();
  });

  it('forwards the browser decision', async () => {
    const persist = vi.fn(async () => true);
    expect(await requestPersistentStorage({ persist })).toBe(true);
    expect(persist).toHaveBeenCalledOnce();
  });
});
