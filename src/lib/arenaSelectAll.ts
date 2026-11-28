import {
  ARENA_MAX_PER_PAGE,
  ArenaError,
  isArenaBlockImportable,
  type ArenaContentEntry,
  type ArenaImageBlock,
  type ArenaPage,
  type ArenaRateLimitStatus,
} from './arena';

// "Select all on channel" pages through a channel's contents on the user's
// explicit request. The free tier allows 120 reads/min per account, shared
// with ordinary browsing, so pages are paced from the response headers and a
// small read budget is always left for the rest of the UI.

/** Above this many blocks the UI asks for confirmation first (Are.na prohibits bulk harvesting). */
export const SELECT_ALL_WARN_THRESHOLD = 200;
/** Fewest reads per selected block. */
export const SELECT_ALL_PER_PAGE = ARENA_MAX_PER_PAGE;
/** Reads kept back for browsing while a select-all runs. */
export const SELECT_ALL_READ_RESERVE = 10;
/** Floor between pages even when the budget is ample. */
export const SELECT_ALL_MIN_INTERVAL_MS = 500;
/** How many 429s one select-all tolerates (each honoring Retry-After) before giving up. */
export const SELECT_ALL_MAX_RATE_LIMIT_WAITS = 3;
/** Hard stop so a malformed `next_page` can never loop forever (10,000 blocks at 100 per page). */
export const SELECT_ALL_MAX_PAGES = 100;

const FALLBACK_WAIT_MS = 60_000;
const MAX_WAIT_MS = 120_000;
const RESET_SLACK_MS = 250;

/** Delay before requesting the next page, given the budget the last response reported. */
export function nextPageDelayMs(rate: ArenaRateLimitStatus, now: number): number {
  if (rate.remaining === null || rate.remaining > SELECT_ALL_READ_RESERVE) return SELECT_ALL_MIN_INTERVAL_MS;
  if (rate.resetAt === null) return FALLBACK_WAIT_MS;
  return Math.min(MAX_WAIT_MS, Math.max(SELECT_ALL_MIN_INTERVAL_MS, rate.resetAt - now + RESET_SLACK_MS));
}

/** How long to wait after a 429, preferring the API's own Retry-After. */
export function rateLimitWaitMs(error: Pick<ArenaError, 'retryAfterMs' | 'resetAt'>, now: number): number {
  const wait = error.retryAfterMs ?? (error.resetAt !== null ? error.resetAt - now : FALLBACK_WAIT_MS);
  return Math.min(MAX_WAIT_MS, Math.max(1000, wait));
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ArenaError('aborted', 'Selecting the channel was cancelled.'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ArenaError('aborted', 'Selecting the channel was cancelled.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface SelectAllProgress {
  /** Pages read so far. */
  pagesRead: number;
  totalPages: number | null;
  collected: number;
  /** Set while pausing for the rate limit; null while reading. */
  waitingMs: number | null;
}

export interface SelectAllResult {
  blocks: ArenaImageBlock[];
  /** Entries that are not importable images (text, links, nested channels, processing blocks). */
  skipped: number;
  pagesRead: number;
}

export interface CollectChannelImagesOptions {
  listPage: (page: number, signal: AbortSignal) => Promise<ArenaPage<ArenaContentEntry>>;
  signal: AbortSignal;
  onProgress?: (progress: SelectAllProgress) => void;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export async function collectChannelImages(options: CollectChannelImagesOptions): Promise<SelectAllResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? abortableSleep;
  const { signal } = options;
  const blocks: ArenaImageBlock[] = [];
  let skipped = 0;
  let pagesRead = 0;
  let totalPages: number | null = null;
  let rateLimitWaits = 0;
  let page = 1;

  const report = (waitingMs: number | null) =>
    options.onProgress?.({ pagesRead, totalPages, collected: blocks.length, waitingMs });

  for (;;) {
    if (signal.aborted) throw new ArenaError('aborted', 'Selecting the channel was cancelled.');
    report(null);
    let result: ArenaPage<ArenaContentEntry>;
    try {
      result = await options.listPage(page, signal);
    } catch (error) {
      if (!(error instanceof ArenaError) || error.kind !== 'rateLimited') throw error;
      rateLimitWaits += 1;
      if (rateLimitWaits > SELECT_ALL_MAX_RATE_LIMIT_WAITS) throw error;
      const wait = rateLimitWaitMs(error, now());
      report(wait);
      await sleep(wait, signal);
      continue;
    }

    pagesRead += 1;
    totalPages = result.meta.totalPages;
    for (const entry of result.items) {
      if (entry.kind === 'image' && isArenaBlockImportable(entry.block)) blocks.push(entry.block);
      else skipped += 1;
    }

    if (!result.meta.hasMore || result.meta.nextPage === null) break;
    if (result.meta.nextPage <= page || pagesRead >= SELECT_ALL_MAX_PAGES) {
      throw new ArenaError('malformed', 'Are.na reported more pages than a channel can hold; selection stopped.');
    }
    page = result.meta.nextPage;

    const delay = nextPageDelayMs(result.rateLimit, now());
    report(delay > SELECT_ALL_MIN_INTERVAL_MS ? delay : null);
    await sleep(delay, signal);
  }

  report(null);
  return { blocks, skipped, pagesRead };
}
