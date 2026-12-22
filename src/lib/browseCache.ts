import { create } from 'zustand';
import type { ArenaImageBlock } from './arena';
import { assetRepository, sha256Hex } from './assetRepository';
import { createStillCache } from './stillCache';
import { requestToPromise, runTransaction } from './libraryDb';

export const MIB = 1024 * 1024;
export type CacheKind = 'still' | 'original';
export interface CacheLimits {
  still: number;
  original: number;
  keepOriginals: boolean;
}
const defaults: CacheLimits = { still: 50 * MIB, original: 512 * MIB, keepOriginals: true };
interface State {
  limits: CacheLimits;
  usage: Record<CacheKind, number>;
  owner: number | null;
  epoch: number;
  clock: number;
}
function initial(): State {
  return { limits: { ...defaults }, usage: { still: 0, original: 0 }, owner: null, epoch: 0, clock: 0 };
}

export async function originalKey(account: number, block: ArenaImageBlock) {
  const { url, bytes, width, height, contentType } = block.original;
  const version = await sha256Hex(new TextEncoder().encode(JSON.stringify([url, bytes, width, height, contentType])));
  return `${account}:${block.id}:${version}`;
}

function open(factory: IDBFactory) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (!factory) {
      reject(new DOMException('Browsing storage unavailable.', 'NotSupportedError'));
      return;
    }
    const request = factory.open('slapchop-browsing', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('state');
      db.createObjectStore('data');
      db.createObjectStore('meta').createIndex('lru', ['kind', 'access']);
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new DOMException('Browsing cache blocked.', 'InvalidStateError'));
  });
}

interface Entry {
  kind: CacheKind;
  size: number;
  access: number;
  type?: string;
  // A committed Library asset replaces its disposable original.
  hash?: string;
}

function remove(tx: IDBTransaction, state: State, id: IDBValidKey, entry: Entry) {
  tx.objectStore('meta').delete(id);
  tx.objectStore('data').delete(id);
  state.usage[entry.kind] -= entry.size;
}

async function trim(tx: IDBTransaction, state: State, kind: CacheKind, limit = state.limits[kind]) {
  const index = tx.objectStore('meta').index('lru');
  const range = IDBKeyRange.bound([kind, 0], [kind, Infinity]);
  while (state.usage[kind] > limit) {
    const cursor = await requestToPromise(index.openCursor(range));
    if (!cursor) break;
    remove(tx, state, cursor.primaryKey, cursor.value);
  }
}

function wipe(tx: IDBTransaction, state: State) {
  tx.objectStore('meta').clear();
  tx.objectStore('data').clear();
  state.usage = { still: 0, original: 0 };
  state.epoch++;
}

export function createBrowseCache(factory = () => globalThis.indexedDB) {
  const useStatus = create(() => ({ ...initial(), unavailable: false, paused: false }));
  let pending: Promise<IDBDatabase> | undefined;
  let session = 0;
  let owner: number | null = null;
  let imports = 0;
  const temporary = createStillCache<Blob>(32, () => {});

  // Metadata, LRU order and payload changes commit together across tabs.
  // Never scan or clone other payloads to account for a write.
  async function transact<T>(work: (tx: IDBTransaction, state: State) => Promise<T>, recoverQuota = false): Promise<T | undefined> {
    try {
      const db = await (pending ??= open(factory()));
      const { state, result } = await runTransaction(db, ['state', 'meta', 'data'], 'readwrite', async (tx) => {
        const store = tx.objectStore('state');
        const state: State = await requestToPromise(store.get('current')) ?? initial();
        const result = await work(tx, state);
        store.put(state, 'current');
        return { state, result };
      });
      useStatus.setState({ ...state, unavailable: false });
      return result;
    } catch (error) {
      if (!(error instanceof DOMException || (error instanceof Error && error.message.startsWith('IndexedDB')))) throw error;
      if (recoverQuota && error.name === 'QuotaExceededError') {
        // Commit eviction separately so the retry can use the freed space.
        await transact(async (tx, state) => {
          await trim(tx, state, 'original', Math.floor(state.usage.original / 2));
          await trim(tx, state, 'still', Math.floor(state.usage.still / 2));
        });
        return transact(work);
      }
      if (error.name === 'InvalidStateError') pending = undefined;
      useStatus.setState({ unavailable: true });
      return undefined;
    }
  }

  // A scroll exposes a whole row at once. Share the transaction and issue
  // requests in parallel so disk commit latency isn't multiplied per tile.
  type Read = (tx: IDBTransaction, state: State) => Promise<Blob | string | undefined>;
  const reads: { work: Read; resolve: (result?: Blob | string) => void; reject: (error: unknown) => void }[] = [];
  function read(work: Read) {
    return new Promise<Blob | string | undefined>((resolve, reject) => {
      reads.push({ work, resolve, reject });
      if (reads.length > 1) return;
      setTimeout(() => {
        const batch = reads.splice(0);
        transact((tx, state) => Promise.all(batch.map((item) => item.work(tx, state)))).then(
          (values) => batch.forEach((item, i) => item.resolve(values?.[i])),
          (error) => batch.forEach((item) => item.reject(error)),
        );
      }, 0);
    });
  }

  function clear() {
    temporary.clear();
    session++;
    return transact(async (tx, state) => { wipe(tx, state); });
  }

  return {
    useStatus,
    clear,
    refresh: () => transact(async () => {}),
    connect(account: number | null) {
      temporary.clear();
      session++;
      owner = account;
      return transact(async (tx, state) => {
        if (account === null || state.owner !== account) wipe(tx, state);
        state.owner = account;
      });
    },
    configure(change: Partial<CacheLimits>) {
      return transact(async (tx, state) => {
        Object.assign(state.limits, change);
        if (change.keepOriginals === false) {
          const range = IDBKeyRange.bound(['original'], ['original', []]);
          tx.objectStore('meta').delete(range);
          tx.objectStore('data').delete(range);
          state.usage.original = 0;
        }
        await trim(tx, state, 'still');
        await trim(tx, state, 'original');
      });
    },
    pause() {
      imports++;
      useStatus.setState({ paused: true });
      return () => {
        imports--;
        useStatus.setState({ paused: imports > 0 });
      };
    },
    scope(local = false) {
      const token = session;
      const account = owner;
      let epoch: number | undefined;
      function valid(state: State) {
        epoch ??= state.epoch;
        return token === session && epoch === state.epoch && (local || (account !== null && state.owner === account));
      }
      return {
        account,
        async get(kind: CacheKind, key: string): Promise<Blob | undefined> {
          const value = await read(async (tx, state) => {
            if (!valid(state)) return;
            const id = [kind, key];
            const meta = tx.objectStore('meta');
            const entry: Entry = await requestToPromise(meta.get(id));
            if (!entry) return;
            entry.access = ++state.clock;
            meta.put(entry, id);
            if (entry.hash) return entry.hash;
            const bytes: unknown = await requestToPromise(tx.objectStore('data').get(id));
            if (bytes instanceof ArrayBuffer && bytes.byteLength === entry.size) return new Blob([bytes], { type: entry.type });
            remove(tx, state, id, entry);
          });
          if (token !== session) return;
          if (typeof value === 'string') return (await assetRepository.get(value))?.blob;
          return value ?? (kind === 'still' ? temporary.get(key) ?? undefined : undefined);
        },
        async linkSaved(items: ReadonlyMap<string, string>) {
          if (!items.size) return;
          await transact(async (tx, state) => {
            if (!valid(state)) return;
            const meta = tx.objectStore('meta');
            await Promise.all(Array.from(items, async ([key, hash]) => {
              const id = ['original', key];
              const previous: Entry = await requestToPromise(meta.get(id));
              if (previous) remove(tx, state, id, previous);
              meta.put({ kind: 'original', access: ++state.clock, size: 0, hash }, id);
            }));
          });
        },
        async put(kind: CacheKind, key: string, blob: Blob) {
          if (kind === 'original' && !useStatus.getState().limits.keepOriginals) return;
          const bytes = await blob.arrayBuffer();
          const size = bytes.byteLength;
          await transact(async (tx, state) => {
            if (!valid(state) || size > state.limits[kind]) return;
            if (kind === 'original' && !state.limits.keepOriginals) return;
            const id = [kind, key];
            const meta = tx.objectStore('meta');
            const previous: Entry = await requestToPromise(meta.get(id));
            if (previous) remove(tx, state, id, previous);
            await requestToPromise(tx.objectStore('data').put(bytes, id));
            meta.put({ kind, access: ++state.clock, size, type: blob.type }, id);
            state.usage[kind] += size;
            await trim(tx, state, kind);
          }, true);
          if (kind === 'still' && token === session && useStatus.getState().unavailable) {
            temporary.set(key, blob);
          }
        },
      };
    },
  };
}

export const browseCache = createBrowseCache();
