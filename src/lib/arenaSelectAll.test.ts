import { describe, expect, it, vi } from 'vitest';
import { ArenaError, type ArenaContentEntry, type ArenaImageBlock, type ArenaPage } from './arena';
import {
  SELECT_ALL_MAX_RATE_LIMIT_WAITS,
  SELECT_ALL_MIN_INTERVAL_MS,
  SELECT_ALL_READ_RESERVE,
  abortableSleep,
  collectChannelImages,
  nextPageDelayMs,
  rateLimitWaitMs,
} from './arenaSelectAll';

function block(id: number, state: ArenaImageBlock['state'] = 'available'): ArenaImageBlock {
  return {
    id,
    title: `Block ${id}`,
    state,
    original: { url: `https://d2w9rnfcy7mm78.cloudfront.net/${id}/original.gif`, contentType: 'image/gif', filename: null, width: null, height: null, bytes: 100 },
    thumbUrl: null,
    previewUrl: null,
    sourceUrl: null,
  };
}

function page(
  current: number,
  total: number,
  items: ArenaContentEntry[],
  remaining: number | null = 100,
  resetAt: number | null = null,
): ArenaPage<ArenaContentEntry> {
  const hasMore = current < total;
  return {
    items,
    meta: { currentPage: current, totalPages: total, totalCount: null, hasMore, nextPage: hasMore ? current + 1 : null },
    rateLimit: { remaining, resetAt },
  };
}

const image = (id: number, state?: ArenaImageBlock['state']): ArenaContentEntry => ({ kind: 'image', block: block(id, state) });

describe('nextPageDelayMs', () => {
  it('uses the minimum interval while the budget is ample or unknown', () => {
    expect(nextPageDelayMs({ remaining: 100, resetAt: 5000 }, 0)).toBe(SELECT_ALL_MIN_INTERVAL_MS);
    expect(nextPageDelayMs({ remaining: null, resetAt: null }, 0)).toBe(SELECT_ALL_MIN_INTERVAL_MS);
  });

  it('waits for the reset once only the reserve is left', () => {
    expect(nextPageDelayMs({ remaining: SELECT_ALL_READ_RESERVE, resetAt: 30_000 }, 10_000)).toBe(20_250);
  });

  it('falls back to a minute when the reset time is unknown, and caps long waits', () => {
    expect(nextPageDelayMs({ remaining: 0, resetAt: null }, 0)).toBe(60_000);
    expect(nextPageDelayMs({ remaining: 0, resetAt: 10_000_000 }, 0)).toBe(120_000);
  });
});

describe('rateLimitWaitMs', () => {
  it('prefers Retry-After, then the reset time, with a floor of one second', () => {
    expect(rateLimitWaitMs({ retryAfterMs: 12_000, resetAt: 99_000 }, 0)).toBe(12_000);
    expect(rateLimitWaitMs({ retryAfterMs: null, resetAt: 8_000 }, 2_000)).toBe(6_000);
    expect(rateLimitWaitMs({ retryAfterMs: 0, resetAt: null }, 0)).toBe(1000);
    expect(rateLimitWaitMs({ retryAfterMs: null, resetAt: null }, 0)).toBe(60_000);
  });
});

describe('collectChannelImages', () => {
  it('collects importable images across pages and counts the rest as skipped', async () => {
    const pages = [
      page(1, 2, [image(1), image(2, 'processing'), { kind: 'unsupported', id: 9, blockType: 'Text', title: null, reason: 'unsupportedType', thumbUrl: null }]),
      page(2, 2, [image(3)]),
    ];
    const listPage = vi.fn(async (n: number) => pages[n - 1]);
    const sleep = vi.fn(async () => undefined);
    const result = await collectChannelImages({ listPage, signal: new AbortController().signal, sleep });
    expect(result.blocks.map((b) => b.id)).toEqual([1, 3]);
    expect(result.skipped).toBe(2);
    expect(result.pagesRead).toBe(2);
    expect(listPage.mock.calls.map((c) => c[0])).toEqual([1, 2]);
    expect(sleep).toHaveBeenCalledWith(SELECT_ALL_MIN_INTERVAL_MS, expect.anything());
  });

  it('paces to the reset when the budget runs low', async () => {
    const listPage = vi.fn(async (n: number) => (n === 1 ? page(1, 2, [image(1)], 2, 40_000) : page(2, 2, [image(2)])));
    const sleep = vi.fn(async () => undefined);
    const progress: (number | null)[] = [];
    await collectChannelImages({ listPage, signal: new AbortController().signal, sleep, now: () => 10_000, onProgress: (p) => progress.push(p.waitingMs) });
    expect(sleep).toHaveBeenCalledWith(30_250, expect.anything());
    expect(progress).toContain(30_250);
  });

  it('honors Retry-After on 429 and retries the same page', async () => {
    let calls = 0;
    const listPage = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new ArenaError('rateLimited', 'limited', { status: 429, retryAfterMs: 7_000 });
      return page(1, 1, [image(5)]);
    });
    const sleep = vi.fn(async () => undefined);
    const result = await collectChannelImages({ listPage, signal: new AbortController().signal, sleep });
    expect(sleep).toHaveBeenCalledWith(7_000, expect.anything());
    expect(listPage).toHaveBeenCalledTimes(2);
    expect(result.blocks.map((b) => b.id)).toEqual([5]);
  });

  it('gives up after repeated 429s instead of looping', async () => {
    const listPage = vi.fn(async () => {
      throw new ArenaError('rateLimited', 'limited', { status: 429, retryAfterMs: 1_000 });
    });
    const sleep = vi.fn(async () => undefined);
    await expect(collectChannelImages({ listPage, signal: new AbortController().signal, sleep })).rejects.toMatchObject({ kind: 'rateLimited' });
    expect(listPage).toHaveBeenCalledTimes(SELECT_ALL_MAX_RATE_LIMIT_WAITS + 1);
  });

  it('propagates other errors without retrying', async () => {
    const listPage = vi.fn(async () => {
      throw new ArenaError('notFound', 'gone', { status: 404 });
    });
    await expect(collectChannelImages({ listPage, signal: new AbortController().signal, sleep: async () => undefined })).rejects.toMatchObject({ kind: 'notFound' });
    expect(listPage).toHaveBeenCalledTimes(1);
  });

  it('stops on a next_page that does not advance', async () => {
    const stuck: ArenaPage<ArenaContentEntry> = {
      items: [image(1)],
      meta: { currentPage: 1, totalPages: 2, totalCount: null, hasMore: true, nextPage: 1 },
      rateLimit: { remaining: 100, resetAt: null },
    };
    await expect(collectChannelImages({ listPage: async () => stuck, signal: new AbortController().signal, sleep: async () => undefined })).rejects.toMatchObject({ kind: 'malformed' });
  });

  it('cancels while waiting between pages', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const listPage = vi.fn(async (n: number) => page(n, 3, [image(n)]));
      const run = collectChannelImages({ listPage, signal: controller.signal });
      const assertion = expect(run).rejects.toMatchObject({ kind: 'aborted' });
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await assertion;
      expect(listPage).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('abortableSleep', () => {
  it('rejects immediately when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(abortableSleep(1000, controller.signal)).rejects.toMatchObject({ kind: 'aborted' });
  });
});
