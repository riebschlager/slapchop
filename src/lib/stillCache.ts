// A bounded, least-recently-used map from an image URL to a still snapshot
// (an object URL). Evicted and cleared entries are handed to `release` so the
// caller can revoke their object URLs.

export interface StillCache {
  get(key: string): string | null;
  set(key: string, value: string): void;
  clear(): void;
  readonly size: number;
}

export function createStillCache(capacity: number, release: (value: string) => void): StillCache {
  if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError(`Still cache capacity must be a positive integer (got ${capacity}).`);
  const entries = new Map<string, string>();

  return {
    get(key) {
      const value = entries.get(key);
      if (value === undefined) return null;
      // Re-insert to mark as most recently used.
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key, value) {
      const existing = entries.get(key);
      if (existing !== undefined) {
        entries.delete(key);
        if (existing !== value) release(existing);
      }
      entries.set(key, value);
      while (entries.size > capacity) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        const evicted = entries.get(oldest);
        entries.delete(oldest);
        if (evicted !== undefined) release(evicted);
      }
    },
    clear() {
      for (const value of entries.values()) release(value);
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}
