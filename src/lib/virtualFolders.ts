import { create } from 'zustand';
import type { VirtualFolder, VirtualFolderItem, VirtualFolderItemProvenance } from '../types';
import {
  assetRepository,
  extensionForMimeType,
  isContentHash,
  isLibraryImageMimeType,
  requestPersistentStorage,
  type AssetRepository,
  type PersistableStorage,
} from './assetRepository';
import { FOLDER_STORE, openLibraryDb, requestToPromise, runTransaction, type OpenLibraryDb } from './libraryDb';

// Virtual folders are ordered manifests of references into the asset
// repository. They are device-local platform state: never part of the
// document store, undo history, or `.slapchop` files.

export interface NewVirtualFolderItem {
  contentHash: string;
  /** Display name; also the basis of the filename `folderToFiles` produces. */
  name: string;
  provenance?: VirtualFolderItemProvenance;
}

export type AddItemSkipReason = 'duplicateContent' | 'duplicateSource' | 'missingAsset';

export interface AddItemsResult {
  folder: VirtualFolder;
  added: VirtualFolderItem[];
  skipped: { item: NewVirtualFolderItem; reason: AddItemSkipReason }[];
}

/** One folder item and the `File` built from its cached bytes. */
export interface VirtualFolderEntry {
  item: VirtualFolderItem;
  file: File;
}

export interface VirtualFolderLibrary {
  list(): Promise<VirtualFolder[]>;
  get(id: string): Promise<VirtualFolder | null>;
  create(name: string): Promise<VirtualFolder>;
  rename(id: string, name: string): Promise<VirtualFolder>;
  delete(id: string): Promise<void>;
  addItems(id: string, items: readonly NewVirtualFolderItem[]): Promise<AddItemsResult>;
  removeItem(folderId: string, itemId: string): Promise<VirtualFolder>;
  /** `orderedItemIds` must be a permutation of the folder's current item ids. */
  reorder(folderId: string, orderedItemIds: readonly string[]): Promise<VirtualFolder>;
  /**
   * The folder and its items paired with their files, all from one manifest
   * read, so a reorder or edit from another window can't mismatch them.
   */
  folderToEntries(id: string): Promise<{ folder: VirtualFolder; entries: VirtualFolderEntry[] }>;
  /** `folderToEntries` without the pairing: one file per item, in folder order. */
  folderToFiles(id: string): Promise<File[]>;
}

export interface VirtualFolderLibraryOptions {
  openDb?: OpenLibraryDb;
  assets?: AssetRepository;
  now?: () => number;
  createId?: () => string;
  storage?: PersistableStorage;
  /** Called with the full, ordered folder list after every committed mutation. */
  onChange?: (folders: VirtualFolder[]) => void;
}

export const MAX_FOLDER_NAME_LENGTH = 120;
const MAX_FILE_STEM_LENGTH = 100;

// C0/C1 controls plus bidi overrides/isolates, which can disguise a name's
// apparent extension or ordering when it is shown in the UI.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;
// Path separators and characters that are reserved in filenames on common
// filesystems, so a name stays a single, portable path segment.
const RESERVED_FILENAME_CHARS = /[/\\:*?"<>|]/g;
const IMAGE_EXTENSION_SUFFIX = /\.(gif|png|jpe?g|webp)$/i;

function normalizeFolderName(name: string): string {
  const normalized = name.replace(UNSAFE_NAME_CHARS, '').replace(/\s+/g, ' ').trim();
  if (!normalized) throw new Error('Folder name cannot be empty.');
  return normalized.slice(0, MAX_FOLDER_NAME_LENGTH);
}

/** Produces a single-segment filename whose extension always matches `mimeType`. */
export function sanitizeFilename(name: string, mimeType: VirtualFolderItem['mimeType'], fallbackStem: string): string {
  let stem = name
    .replace(UNSAFE_NAME_CHARS, '')
    .replace(RESERVED_FILENAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(IMAGE_EXTENSION_SUFFIX, '')
    // Leading dots would make a hidden file or a `..` segment.
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  stem = stem.slice(0, MAX_FILE_STEM_LENGTH).trim();
  if (!stem) stem = fallbackStem;
  return `${stem}.${extensionForMimeType(mimeType)}`;
}

function uniqueFilename(filename: string, used: Set<string>): string {
  if (!used.has(filename.toLowerCase())) {
    used.add(filename.toLowerCase());
    return filename;
  }
  const dot = filename.lastIndexOf('.');
  const stem = filename.slice(0, dot);
  const extension = filename.slice(dot);
  for (let n = 2; ; n += 1) {
    const candidate = `${stem} (${n})${extension}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

function sourceKey(provenance: VirtualFolderItemProvenance | undefined): string | null {
  return provenance ? `${provenance.provider}:${provenance.blockId}` : null;
}

// ------------------------------------------------------- record validation

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isOptionalPositiveInt(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isInteger(value) && value > 0);
}

function parseProvenance(value: unknown): VirtualFolderItemProvenance | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) return null;
  const record: Record<string, unknown> = { ...value };
  const { provider, blockId, channelSlug, title, sourceUrl } = record;
  if (provider !== 'arena') return null;
  if (!isNonEmptyString(blockId) || typeof channelSlug !== 'string' || typeof title !== 'string') return null;
  const url = typeof sourceUrl === 'string' ? sourceUrl : sourceUrl === null ? null : undefined;
  if (url === undefined) return null;
  return { provider, blockId, channelSlug, title, sourceUrl: url };
}

function parseItem(value: unknown): VirtualFolderItem | null {
  if (typeof value !== 'object' || value === null) return null;
  const record: Record<string, unknown> = { ...value };
  const { id, contentHash, name, mimeType, width, height, animated } = record;
  if (!isNonEmptyString(id) || !isContentHash(contentHash) || typeof name !== 'string') return null;
  if (!isLibraryImageMimeType(mimeType) || typeof animated !== 'boolean') return null;
  if (!isOptionalPositiveInt(width) || !isOptionalPositiveInt(height)) return null;
  const provenance = parseProvenance(record.provenance);
  if (provenance === null) return null;
  const item: VirtualFolderItem = { id, contentHash, name, mimeType, animated };
  if (width !== undefined) item.width = width;
  if (height !== undefined) item.height = height;
  if (provenance) item.provenance = provenance;
  return item;
}

/** Validates a manifest read back from storage instead of trusting its shape. */
export function parseVirtualFolder(value: unknown): VirtualFolder | null {
  if (typeof value !== 'object' || value === null) return null;
  const record: Record<string, unknown> = { ...value };
  const { id, name, createdAt, updatedAt, items } = record;
  if (!isNonEmptyString(id) || typeof name !== 'string') return null;
  if (typeof createdAt !== 'number' || typeof updatedAt !== 'number') return null;
  if (!Array.isArray(items)) return null;
  const parsedItems: VirtualFolderItem[] = [];
  for (const raw of items) {
    const item = parseItem(raw);
    if (!item) return null;
    parsedItems.push(item);
  }
  return { id, name, createdAt, updatedAt, items: parsedItems };
}

function readFolder(value: unknown, id: string): VirtualFolder | null {
  if (value === undefined) return null;
  const folder = parseVirtualFolder(value);
  if (!folder) throw new Error(`Library folder ${id} is corrupt and could not be read.`);
  return folder;
}

function sortFolders(folders: VirtualFolder[]): VirtualFolder[] {
  return folders.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

function folderNotFound(id: string): Error {
  return new Error(`Library folder ${id} no longer exists.`);
}

// ------------------------------------------------------------------ library

export function createVirtualFolderLibrary(options: VirtualFolderLibraryOptions = {}): VirtualFolderLibrary {
  const openDb = options.openDb ?? openLibraryDb;
  const assets = options.assets ?? assetRepository;
  const now = options.now ?? Date.now;
  const createId = options.createId ?? (() => crypto.randomUUID());
  const storage = options.storage ?? (typeof navigator === 'undefined' ? undefined : navigator.storage);
  let persistRequested = false;

  // Mutations run one at a time so garbage collection never races an addItems
  // that is about to reference the same bytes. This serializes within one
  // window; separate windows share the database without that guarantee.
  let queue: Promise<unknown> = Promise.resolve();
  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function readAll(): Promise<VirtualFolder[]> {
    const db = await openDb();
    const records = await runTransaction(db, [FOLDER_STORE], 'readonly', async (tx) =>
      requestToPromise(tx.objectStore(FOLDER_STORE).getAll()),
    );
    const folders: VirtualFolder[] = [];
    for (const record of records) {
      const folder = parseVirtualFolder(record);
      if (!folder) throw new Error('A library folder is corrupt and could not be read.');
      folders.push(folder);
    }
    return sortFolders(folders);
  }

  async function readOne(id: string): Promise<VirtualFolder | null> {
    const db = await openDb();
    return runTransaction(db, [FOLDER_STORE], 'readonly', async (tx) =>
      readFolder(await requestToPromise(tx.objectStore(FOLDER_STORE).get(id)), id),
    );
  }

  /** Read-modify-write of one folder inside a single transaction. */
  async function updateFolder(id: string, change: (folder: VirtualFolder) => VirtualFolder): Promise<VirtualFolder> {
    const db = await openDb();
    return runTransaction(db, [FOLDER_STORE], 'readwrite', async (tx) => {
      const store = tx.objectStore(FOLDER_STORE);
      const current = readFolder(await requestToPromise(store.get(id)), id);
      if (!current) throw folderNotFound(id);
      const next = change(current);
      store.put(next);
      return next;
    });
  }

  /** Removes candidate blobs that no remaining folder references. */
  async function collectGarbage(candidates: Iterable<string>): Promise<VirtualFolder[]> {
    const folders = await readAll();
    const referenced = new Set<string>();
    for (const folder of folders) for (const item of folder.items) referenced.add(item.contentHash);
    for (const hash of new Set(candidates)) {
      if (!referenced.has(hash)) await assets.remove(hash);
    }
    return folders;
  }

  async function notify(folders?: VirtualFolder[]): Promise<void> {
    if (!options.onChange) return;
    options.onChange(folders ?? (await readAll()));
  }

  const library: VirtualFolderLibrary = {
    list: readAll,
    get: readOne,

    create(name) {
      return serialize(async () => {
        const folderName = normalizeFolderName(name);
        const db = await openDb();
        const timestamp = now();
        const folder: VirtualFolder = { id: createId(), name: folderName, createdAt: timestamp, updatedAt: timestamp, items: [] };
        const wasEmpty = await runTransaction(db, [FOLDER_STORE], 'readwrite', async (tx) => {
          const store = tx.objectStore(FOLDER_STORE);
          const count = await requestToPromise(store.count());
          store.add(folder);
          return count === 0;
        });
        if (wasEmpty && !persistRequested) {
          persistRequested = true;
          // Persistence is best-effort: the folder already exists, and a denied
          // or failed request only leaves the data evictable.
          requestPersistentStorage(storage).catch((error: unknown) => {
            console.warn('Could not request persistent storage for the image library:', error);
          });
        }
        await notify();
        return folder;
      });
    },

    rename(id, name) {
      return serialize(async () => {
        const folderName = normalizeFolderName(name);
        const folder = await updateFolder(id, (current) => ({ ...current, name: folderName, updatedAt: now() }));
        await notify();
        return folder;
      });
    },

    delete(id) {
      return serialize(async () => {
        const db = await openDb();
        const removed = await runTransaction(db, [FOLDER_STORE], 'readwrite', async (tx) => {
          const store = tx.objectStore(FOLDER_STORE);
          const current = readFolder(await requestToPromise(store.get(id)), id);
          if (!current) throw folderNotFound(id);
          store.delete(id);
          return current;
        });
        const folders = await collectGarbage(removed.items.map((item) => item.contentHash));
        await notify(folders);
      });
    },

    addItems(id, inputs) {
      return serialize(async () => {
        // Asset metadata is the source of truth for type, size, and animation,
        // so a caller cannot reference bytes that were never stored.
        const resolved: { input: NewVirtualFolderItem; item: VirtualFolderItem | null }[] = [];
        for (const input of inputs) {
          if (!isContentHash(input.contentHash)) {
            throw new Error('addItems received an item whose content hash is not a SHA-256 hex string.');
          }
          const meta = await assets.getMeta(input.contentHash);
          if (!meta) {
            resolved.push({ input, item: null });
            continue;
          }
          const item: VirtualFolderItem = {
            id: createId(),
            contentHash: input.contentHash,
            name: input.name.replace(UNSAFE_NAME_CHARS, '').trim(),
            mimeType: meta.mimeType,
            animated: meta.animated,
          };
          if (meta.width !== undefined) item.width = meta.width;
          if (meta.height !== undefined) item.height = meta.height;
          if (input.provenance) item.provenance = { ...input.provenance };
          resolved.push({ input, item });
        }

        const added: VirtualFolderItem[] = [];
        const skipped: AddItemsResult['skipped'] = [];
        const folder = await updateFolder(id, (current) => {
          const hashes = new Set(current.items.map((item) => item.contentHash));
          const sources = new Set(current.items.map((item) => sourceKey(item.provenance)).filter((key) => key !== null));
          for (const { input, item } of resolved) {
            if (!item) {
              skipped.push({ item: input, reason: 'missingAsset' });
              continue;
            }
            const source = sourceKey(item.provenance);
            if (source !== null && sources.has(source)) {
              skipped.push({ item: input, reason: 'duplicateSource' });
              continue;
            }
            if (hashes.has(item.contentHash)) {
              skipped.push({ item: input, reason: 'duplicateContent' });
              continue;
            }
            hashes.add(item.contentHash);
            if (source !== null) sources.add(source);
            added.push(item);
          }
          return added.length === 0 ? current : { ...current, items: [...current.items, ...added], updatedAt: now() };
        });
        if (added.length > 0) await notify();
        return { folder, added, skipped };
      });
    },

    removeItem(folderId, itemId) {
      return serialize(async () => {
        let removedHash = '';
        const folder = await updateFolder(folderId, (current) => {
          const index = current.items.findIndex((item) => item.id === itemId);
          if (index === -1) throw new Error(`Item ${itemId} is not in library folder "${current.name}".`);
          removedHash = current.items[index].contentHash;
          return { ...current, items: current.items.filter((item) => item.id !== itemId), updatedAt: now() };
        });
        const folders = await collectGarbage([removedHash]);
        await notify(folders);
        return folder;
      });
    },

    reorder(folderId, orderedItemIds) {
      return serialize(async () => {
        const folder = await updateFolder(folderId, (current) => {
          const byId = new Map(current.items.map((item) => [item.id, item]));
          const unique = new Set(orderedItemIds);
          if (orderedItemIds.length !== current.items.length || unique.size !== current.items.length) {
            throw new Error(`Reorder for library folder "${current.name}" must list each item exactly once.`);
          }
          const items: VirtualFolderItem[] = [];
          for (const itemId of orderedItemIds) {
            const item = byId.get(itemId);
            if (!item) throw new Error(`Item ${itemId} is not in library folder "${current.name}".`);
            items.push(item);
          }
          return { ...current, items, updatedAt: now() };
        });
        await notify();
        return folder;
      });
    },

    async folderToEntries(id) {
      const folder = await readOne(id);
      if (!folder) throw folderNotFound(id);
      const used = new Set<string>();
      const entries: VirtualFolderEntry[] = [];
      for (const [index, item] of folder.items.entries()) {
        const asset = await assets.get(item.contentHash);
        if (!asset) {
          throw new Error(`"${item.name || `Item ${index + 1}`}" in library folder "${folder.name}" is missing its cached image.`);
        }
        const filename = uniqueFilename(sanitizeFilename(item.name, asset.meta.mimeType, `image-${index + 1}`), used);
        entries.push({ item, file: new File([asset.blob], filename, { type: asset.meta.mimeType, lastModified: asset.meta.importedAt }) });
      }
      return { folder, entries };
    },

    async folderToFiles(id) {
      const { entries } = await library.folderToEntries(id);
      return entries.map((entry) => entry.file);
    },
  };
  return library;
}

// ------------------------------------------------------------- UI mirror

export type LibraryStatus = 'idle' | 'loading' | 'ready' | 'error';

interface LibraryStoreState {
  folders: VirtualFolder[];
  status: LibraryStatus;
  error: string | null;
  /** Reloads the folder list from storage. */
  refresh: () => Promise<void>;
}

/**
 * Read-only mirror of the folder list for the UI. Deliberately separate from
 * the document store: it is never part of undo history (`partialize`) or of
 * saved projects. Mutations go through `virtualFolders`, which pushes the
 * committed list here.
 */
export const useLibraryStore = create<LibraryStoreState>()((set) => ({
  folders: [],
  status: 'idle',
  error: null,
  refresh: async () => {
    set({ status: 'loading', error: null });
    try {
      const folders = await virtualFolders.list();
      set({ folders, status: 'ready' });
    } catch (error) {
      // Surface the failure to the UI instead of rejecting into a click handler.
      set({ status: 'error', error: error instanceof Error ? error.message : String(error) });
    }
  },
}));

export const virtualFolders: VirtualFolderLibrary = createVirtualFolderLibrary({
  onChange: (folders) => useLibraryStore.setState({ folders, status: 'ready', error: null }),
});
