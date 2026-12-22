import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assetRepository } from './assetRepository';
import { createBrowseCache, MIB, originalKey } from './browseCache';
import type { ArenaImageBlock } from './arena';

beforeEach(() => vi.stubGlobal('IDBKeyRange', IDBKeyRange));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup() {
  const factory = new IDBFactory();
  const create = () => createBrowseCache(() => factory);
  return { cache: create(), create };
}

const blob = new Blob(['1234'], { type: 'image/gif' });

describe('disposable browsing storage', () => {
  it('persists separate budgets, touches on read and trims oldest by bytes', async () => {
    const { cache, create } = setup();
    await cache.connect(42);
    expect(cache.useStatus.getState().limits).toMatchObject({ still: 50 * MIB, original: 512 * MIB });
    await cache.configure({ original: 8 });
    const scope = cache.scope();
    await scope.put('still', 'b', blob);
    await scope.put('original', 'a', blob);
    await scope.put('original', 'b', blob);
    await scope.get('original', 'a');
    await scope.put('original', 'c', blob);
    const reopened = create();
    await reopened.connect(42);
    expect(reopened.useStatus.getState().usage).toEqual({ still: 4, original: 8 });
    expect(await reopened.scope().get('original', 'b')).toBeUndefined();
    expect(await (await reopened.scope().get('original', 'a'))?.text()).toBe('1234');
    await reopened.configure({ original: 3 });
    expect(reopened.useStatus.getState().usage).toEqual({ still: 4, original: 0 });
  });

  it('forgets private data across tabs and rejects late writes', async () => {
    const { cache, create } = setup();
    await cache.connect(1);
    const first = cache.scope();
    await first.put('original', 'a', blob);
    const other = create();
    await other.connect(2);
    await first.put('still', 'b', blob);
    expect(await other.scope().get('original', 'a')).toBeUndefined();
    expect(await other.scope().get('still', 'b')).toBeUndefined();
    const pending = other.scope();
    await other.connect(null);
    await pending.put('original', 'late', blob);
    expect(other.useStatus.getState().usage.original).toBe(0);
  });

  it('disables originals independently and guards clear against pending writes', async () => {
    const { cache } = setup();
    await cache.connect(10);
    await cache.scope().put('still', 'a', blob);
    await cache.scope().put('original', 'a', blob);
    await cache.configure({ keepOriginals: false });
    const pending = cache.scope();
    await pending.put('original', 'a', blob);
    expect(cache.useStatus.getState().usage).toEqual({ still: 4, original: 0 });
    await cache.clear();
    await pending.put('still', 'a', blob);
    expect(cache.useStatus.getState().usage.still).toBe(0);
  });

  it('replaces originals with saved references and tolerates folder deletion', async () => {
    const { cache } = setup();
    await cache.connect(1);
    const scope = cache.scope();
    await scope.put('original', 'a', blob);
    await scope.linkSaved(new Map([['a', 'saved']]));
    expect(cache.useStatus.getState().usage.original).toBe(0);
    const get = vi.spyOn(assetRepository, 'get').mockResolvedValue(null);
    expect(await scope.get('original', 'a')).toBeUndefined();
    expect(get).toHaveBeenCalledWith('saved');
    const remove = vi.spyOn(assetRepository, 'remove');
    await cache.clear();
    expect(remove).not.toHaveBeenCalled();
  });

  it('falls back to a miss when storage is blocked', async () => {
    const cache = createBrowseCache(() => { throw new DOMException('Blocked', 'SecurityError'); });
    await cache.connect(1);
    await cache.scope().put('original', 'a', blob);
    expect(await cache.scope().get('original', 'a')).toBeUndefined();
    expect(cache.useStatus.getState().unavailable).toBe(true);
    await cache.scope().put('still', 'a', blob);
    expect(await cache.scope().get('still', 'a')).toBe(blob);
    await cache.clear();
    expect(await cache.scope().get('still', 'a')).toBeUndefined();
  });

  it('keys by account, block and exact original version, never a thumbnail URL', async () => {
    const block: ArenaImageBlock = {
      id: 2, state: 'available', title: null, thumbUrl: null, previewUrl: null, sourceUrl: null,
      original: { url: 'https://example.org/private.gif', bytes: 4, width: 2, height: 2, filename: null, contentType: 'image/gif' },
    };
    const key = await originalKey(1, block);
    expect(key).not.toContain('private');
    expect(await originalKey(2, block)).not.toBe(key);
    expect(await originalKey(1, { ...block, id: 4 })).not.toBe(key);
    expect(await originalKey(1, { ...block, thumbUrl: 'different' })).toBe(key);
    expect(await originalKey(1, { ...block, original: { ...block.original, bytes: 5 } })).not.toBe(key);
  });
});
