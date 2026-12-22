import type { LibraryImageMimeType, StoredAssetMeta } from '../types';
import {
  ASSET_BYTES_STORE,
  ASSET_META_STORE,
  openLibraryDb,
  requestToPromise,
  runTransaction,
  type OpenLibraryDb,
} from './libraryDb';

// Content-addressed store for imported image bytes. Callers see only this
// interface so the IndexedDB adapter can later be swapped for an app-data
// filesystem adapter without changing folders or the import pipeline.

export interface AssetMetaInput {
  mimeType: LibraryImageMimeType;
  width?: number;
  height?: number;
  animated: boolean;
}

export interface StoredAsset {
  hash: string;
  blob: Blob;
  meta: StoredAssetMeta;
}

export interface AssetUsage {
  count: number;
  bytes: number;
}

export interface AssetRepository {
  /** Stores the bytes if absent and returns their SHA-256 hex. Re-putting existing bytes keeps the original record. */
  put(blob: Blob, meta: AssetMetaInput): Promise<string>;
  get(hash: string): Promise<StoredAsset | null>;
  getMeta(hash: string): Promise<StoredAssetMeta | null>;
  has(hash: string): Promise<boolean>;
  remove(hash: string): Promise<void>;
  usage(onSize?: (hash: string, bytes: number) => void): Promise<AssetUsage>;
}

export const LIBRARY_IMAGE_MIME_TYPES: readonly LibraryImageMimeType[] = [
  'image/gif',
  'image/png',
  'image/jpeg',
  'image/webp',
];

const EXTENSION_BY_MIME: Record<LibraryImageMimeType, string> = {
  'image/gif': 'gif',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

export function isLibraryImageMimeType(value: unknown): value is LibraryImageMimeType {
  return typeof value === 'string' && (LIBRARY_IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

export function extensionForMimeType(mimeType: LibraryImageMimeType): string {
  return EXTENSION_BY_MIME[mimeType];
}

const HASH_PATTERN = /^[0-9a-f]{64}$/;

export function isContentHash(value: unknown): value is string {
  return typeof value === 'string' && HASH_PATTERN.test(value);
}

export async function sha256Hex(data: BufferSource): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  let hex = '';
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

function assertContentHash(hash: string): void {
  if (!isContentHash(hash)) {
    throw new Error('Asset hash must be a 64-character lowercase SHA-256 hex string.');
  }
}

function isOptionalDimension(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value > 0);
}

function assertMetaInput(meta: AssetMetaInput): void {
  if (!isLibraryImageMimeType(meta.mimeType)) {
    throw new Error(`Unsupported library image type "${String(meta.mimeType)}"; expected GIF, PNG, JPEG, or WebP.`);
  }
  if (!isOptionalDimension(meta.width) || !isOptionalDimension(meta.height)) {
    throw new Error('Asset width and height must be positive integers when provided.');
  }
}

/** Validates a record read back from storage instead of trusting its shape. */
export function parseStoredAssetMeta(value: unknown): StoredAssetMeta | null {
  if (typeof value !== 'object' || value === null) return null;
  const record: Record<string, unknown> = { ...value };
  const { mimeType, byteSize, width, height, animated, importedAt } = record;
  if (!isLibraryImageMimeType(mimeType)) return null;
  if (typeof byteSize !== 'number' || !Number.isInteger(byteSize) || byteSize < 0) return null;
  if (!isOptionalDimension(width) || !isOptionalDimension(height)) return null;
  if (typeof animated !== 'boolean') return null;
  if (typeof importedAt !== 'number' || !Number.isFinite(importedAt)) return null;
  const meta: StoredAssetMeta = { mimeType, byteSize, animated, importedAt };
  if (typeof width === 'number') meta.width = width;
  if (typeof height === 'number') meta.height = height;
  return meta;
}

function readMeta(value: unknown, hash: string): StoredAssetMeta | null {
  if (value === undefined) return null;
  const meta = parseStoredAssetMeta(value);
  if (!meta) throw new Error(`Image library record ${hash.slice(0, 12)}… is corrupt (invalid metadata).`);
  return meta;
}

export interface IdbAssetRepositoryOptions {
  openDb?: OpenLibraryDb;
  now?: () => number;
}

export function createIdbAssetRepository(options: IdbAssetRepositoryOptions = {}): AssetRepository {
  const openDb = options.openDb ?? openLibraryDb;
  const now = options.now ?? Date.now;

  return {
    async put(blob, metaInput) {
      assertMetaInput(metaInput);
      // Bytes are stored as an ArrayBuffer rather than a Blob: Blob values in
      // IndexedDB have had WebKit-specific failures, and ArrayBuffer clones
      // identically in every engine and in tests.
      const bytes = await blob.arrayBuffer();
      const hash = await sha256Hex(bytes);
      const meta: StoredAssetMeta = {
        mimeType: metaInput.mimeType,
        byteSize: bytes.byteLength,
        animated: metaInput.animated,
        importedAt: now(),
      };
      if (metaInput.width !== undefined) meta.width = metaInput.width;
      if (metaInput.height !== undefined) meta.height = metaInput.height;

      const db = await openDb();
      await runTransaction(db, [ASSET_META_STORE, ASSET_BYTES_STORE], 'readwrite', async (tx) => {
        const existing = await requestToPromise(tx.objectStore(ASSET_META_STORE).getKey(hash));
        if (existing !== undefined) return;
        // Preserve a quota error from the bytes request for the import retry.
        await requestToPromise(tx.objectStore(ASSET_BYTES_STORE).put(bytes, hash));
        tx.objectStore(ASSET_META_STORE).put(meta, hash);
      });
      return hash;
    },

    async get(hash) {
      assertContentHash(hash);
      const db = await openDb();
      return runTransaction(db, [ASSET_META_STORE, ASSET_BYTES_STORE], 'readonly', async (tx) => {
        const metaRequest = tx.objectStore(ASSET_META_STORE).get(hash);
        const bytesRequest = tx.objectStore(ASSET_BYTES_STORE).get(hash);
        const meta = readMeta(await requestToPromise(metaRequest), hash);
        const bytes: unknown = await requestToPromise(bytesRequest);
        if (!meta) return null;
        if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== meta.byteSize) {
          throw new Error(`Image library record ${hash.slice(0, 12)}… is corrupt (missing or truncated bytes).`);
        }
        return { hash, blob: new Blob([bytes], { type: meta.mimeType }), meta };
      });
    },

    async getMeta(hash) {
      assertContentHash(hash);
      const db = await openDb();
      return runTransaction(db, [ASSET_META_STORE], 'readonly', async (tx) =>
        readMeta(await requestToPromise(tx.objectStore(ASSET_META_STORE).get(hash)), hash),
      );
    },

    async has(hash) {
      assertContentHash(hash);
      const db = await openDb();
      return runTransaction(db, [ASSET_META_STORE], 'readonly', async (tx) =>
        (await requestToPromise(tx.objectStore(ASSET_META_STORE).getKey(hash))) !== undefined,
      );
    },

    async remove(hash) {
      assertContentHash(hash);
      const db = await openDb();
      await runTransaction(db, [ASSET_META_STORE, ASSET_BYTES_STORE], 'readwrite', async (tx) => {
        tx.objectStore(ASSET_META_STORE).delete(hash);
        tx.objectStore(ASSET_BYTES_STORE).delete(hash);
      });
    },

    async usage(onSize) {
      const db = await openDb();
      const [records, hashes] = await runTransaction(db, [ASSET_META_STORE], 'readonly', async (tx) => {
        const store = tx.objectStore(ASSET_META_STORE);
        return Promise.all([requestToPromise(store.getAll()), onSize ? requestToPromise(store.getAllKeys()) : []]);
      });
      let bytes = 0;
      for (const [index, record] of records.entries()) {
        const meta = parseStoredAssetMeta(record);
        if (!meta) throw new Error('Image library usage could not be computed: a metadata record is corrupt.');
        onSize?.(String(hashes[index]), meta.byteSize);
        bytes += meta.byteSize;
      }
      return { count: records.length, bytes };
    },
  };
}

export const assetRepository: AssetRepository = createIdbAssetRepository();

/** The subset of `StorageManager` used here, so tests can inject it. */
export interface PersistableStorage {
  persist?: () => Promise<boolean>;
}

/**
 * Asks the browser not to evict library data under storage pressure. Returns
 * null when the API is unavailable (older WebKit, non-secure contexts).
 */
export async function requestPersistentStorage(
  storage: PersistableStorage | undefined = typeof navigator === 'undefined' ? undefined : navigator.storage,
): Promise<boolean | null> {
  if (!storage || typeof storage.persist !== 'function') return null;
  return storage.persist();
}
