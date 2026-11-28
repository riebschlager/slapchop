import { describe, expect, it, vi } from 'vitest';
import { createStillCache } from './stillCache';

describe('createStillCache', () => {
  it('returns stored stills and null for misses', () => {
    const cache = createStillCache(2, vi.fn());
    cache.set('a', 'blob:a');
    expect(cache.get('a')).toBe('blob:a');
    expect(cache.get('b')).toBeNull();
  });

  it('evicts the least recently used entry and releases it', () => {
    const release = vi.fn();
    const cache = createStillCache(2, release);
    cache.set('a', 'blob:a');
    cache.set('b', 'blob:b');
    cache.get('a'); // a is now more recent than b
    cache.set('c', 'blob:c');
    expect(release).toHaveBeenCalledWith('blob:b');
    expect(cache.get('b')).toBeNull();
    expect(cache.get('a')).toBe('blob:a');
    expect(cache.size).toBe(2);
  });

  it('releases a replaced value', () => {
    const release = vi.fn();
    const cache = createStillCache(2, release);
    cache.set('a', 'blob:1');
    cache.set('a', 'blob:2');
    expect(release).toHaveBeenCalledWith('blob:1');
    expect(cache.get('a')).toBe('blob:2');
  });

  it('releases everything on clear', () => {
    const release = vi.fn();
    const cache = createStillCache(3, release);
    cache.set('a', 'blob:a');
    cache.set('b', 'blob:b');
    cache.clear();
    expect(release.mock.calls.map((c) => c[0]).sort()).toEqual(['blob:a', 'blob:b']);
    expect(cache.size).toBe(0);
  });

  it('rejects a non-positive capacity', () => {
    expect(() => createStillCache(0, vi.fn())).toThrow(RangeError);
  });
});
