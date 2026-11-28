// Shared IndexedDB schema for the image library. Asset bytes, asset metadata,
// and folder manifests live in one database so a later migration can move them
// together; each module only touches its own stores.

export const LIBRARY_DB_NAME = 'slapchop-library';
export const LIBRARY_DB_VERSION = 1;

/** Asset metadata keyed by content hash; small, so usage() can scan it cheaply. */
export const ASSET_META_STORE = 'assetMeta';
/** Asset bytes (ArrayBuffer) keyed by content hash. */
export const ASSET_BYTES_STORE = 'assetBytes';
/** Virtual folder manifests keyed by folder id. */
export const FOLDER_STORE = 'folders';

export type OpenLibraryDb = () => Promise<IDBDatabase>;

export function createLibraryDbOpener(getFactory: () => IDBFactory | undefined): OpenLibraryDb {
  let pending: Promise<IDBDatabase> | null = null;

  return () => {
    if (pending) return pending;
    const factory = getFactory();
    if (!factory) {
      return Promise.reject(
        new Error('IndexedDB is unavailable in this environment, so the image library cannot be stored on this device.'),
      );
    }

    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(LIBRARY_DB_NAME, LIBRARY_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        // Version 1 creates every store; later versions add migrations here.
        if (!db.objectStoreNames.contains(ASSET_META_STORE)) db.createObjectStore(ASSET_META_STORE);
        if (!db.objectStoreNames.contains(ASSET_BYTES_STORE)) db.createObjectStore(ASSET_BYTES_STORE);
        if (!db.objectStoreNames.contains(FOLDER_STORE)) db.createObjectStore(FOLDER_STORE, { keyPath: 'id' });
      };
      request.onblocked = () => {
        reject(new Error('The image library database is blocked by another open Slapchop window. Close other windows and try again.'));
      };
      request.onerror = () => {
        reject(new Error(`Could not open the image library database: ${request.error?.message ?? 'unknown error'}`));
      };
      request.onsuccess = () => {
        const db = request.result;
        // Another window upgrading the schema must not be blocked by this
        // connection; drop it so the next call reopens at the new version.
        db.onversionchange = () => {
          db.close();
          pending = null;
        };
        resolve(db);
      };
    });

    pending = opening;
    opening.catch(() => {
      if (pending === opening) pending = null;
    });
    return opening;
  };
}

export const openLibraryDb: OpenLibraryDb = createLibraryDbOpener(() =>
  typeof indexedDB === 'undefined' ? undefined : indexedDB,
);

export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction was aborted'));
  });
}

/**
 * Runs `work` inside one transaction and resolves once it has committed. If
 * `work` throws, the transaction is aborted so no write issued before the
 * throw commits. `work` must only await IndexedDB requests from `tx`; awaiting
 * anything else lets the transaction auto-commit early.
 */
export async function runTransaction<T>(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(stores, mode);
  const done = transactionDone(tx);
  let result: T;
  try {
    result = await work(tx);
  } catch (error) {
    // The work's error is the one worth reporting; the abort that follows
    // would otherwise surface as a second, unhandled rejection.
    done.catch(() => undefined);
    abortIfActive(tx);
    throw error;
  }
  await done;
  return result;
}

function abortIfActive(tx: IDBTransaction): void {
  try {
    tx.abort();
  } catch (error) {
    // A transaction that already finished (committed or aborted by a failed
    // request) rejects abort() with InvalidStateError; nothing is left to undo.
    if (!(error instanceof DOMException && error.name === 'InvalidStateError')) throw error;
  }
}
