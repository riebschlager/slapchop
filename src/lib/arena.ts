import type { LibraryImageMimeType, VirtualFolderItemProvenance } from '../types';
import type { RemoteImageCandidate } from './assetImport';
import { isLibraryImageMimeType } from './assetRepository';
import { getToken as getStoredToken } from './credentials';
import type { NewVirtualFolderItem } from './virtualFolders';

// Typed, read-only client for the Are.na v3 API. The webview calls the API
// directly (CORS `*`, `authorization` allowed), so this runs unchanged in the
// browser and in Tauri. Payloads are validated into minimal DTOs rather than
// trusted.
//
// Invariants:
// - The token is read per request and only ever placed in the Authorization
//   header of requests to ARENA_API_BASE. It never appears in an error
//   message, a DTO, or a log line, and never reaches the image CDN (originals
//   are fetched by `browserFetchBytes`, which sends no credentials).
// - Nothing here pages through a whole channel. The free tier allows 120
//   reads/min per account; callers load pages on demand.

export const ARENA_API_BASE = 'https://api.are.na/v3';

/**
 * Hosts that serve Are.na originals (`image.src`). The `images.are.na` variant
 * URLs re-encode to WebP/JPEG and lose GIF animation, so they are deliberately
 * absent: they are for thumbnails only. Some thumbnails are served from this
 * host too, so the allowlist doesn't distinguish them; imports always use
 * `original.url`.
 */
export const ARENA_ORIGINAL_HOSTS: readonly string[] = ['d2w9rnfcy7mm78.cloudfront.net'];

export const ARENA_DEFAULT_PER_PAGE = 48;
export const ARENA_MAX_PER_PAGE = 100;

// ------------------------------------------------------------------ DTOs

export interface ArenaMe {
  id: number;
  slug: string;
  name: string;
  /** `guest | free | premium | supporter` today; kept open so a new tier doesn't break connecting. */
  tier: string;
}

export type ArenaChannelVisibility = 'public' | 'private' | 'closed';

export interface ArenaChannel {
  id: number;
  slug: string;
  title: string;
  visibility: ArenaChannelVisibility;
  counts: { blocks: number; channels: number; contents: number };
}

export type ArenaBlockState = 'processing' | 'available' | 'failed';

export interface ArenaImageBlock {
  id: number;
  title: string | null;
  state: ArenaBlockState;
  original: {
    url: string;
    contentType: LibraryImageMimeType;
    filename: string | null;
    /** Null when Are.na doesn't know (GIPHY embeds); read dimensions from the decoded bytes instead. */
    width: number | null;
    height: number | null;
    bytes: number | null;
  };
  /**
   * `image.square.src`, for display only. Usually on the images.are.na resize
   * service, but live GIF channels serve it from the originals host, where it
   * may be a full-size (and animated) file.
   */
  thumbUrl: string | null;
  previewUrl: string | null;
  /** Attribution URL (for example the GIPHY page the block came from). */
  sourceUrl: string | null;
}

export type ArenaUnsupportedReason =
  /** A block type that can't hold an importable image (Text, Link, PendingBlock, unknown types). */
  | 'unsupportedType'
  /** An Image/Embed/Attachment whose file isn't GIF, PNG, JPEG, or WebP (video embeds, PDFs, HEIC). */
  | 'unsupportedFormat'
  /** Still processing on Are.na and has no original yet. */
  | 'notReady'
  /** The entry didn't match the documented shape. */
  | 'malformed';

export type ArenaContentEntry =
  | { kind: 'image'; block: ArenaImageBlock }
  | { kind: 'channel'; channel: ArenaChannel }
  | {
      kind: 'unsupported';
      id: number | null;
      blockType: string;
      title: string | null;
      reason: ArenaUnsupportedReason;
      thumbUrl: string | null;
    };

export interface ArenaPageMeta {
  currentPage: number;
  totalPages: number;
  /** Null if the API omitted it. */
  totalCount: number | null;
  hasMore: boolean;
  nextPage: number | null;
}

/** Read-budget headers from the response, so callers can pace multi-page work. */
export interface ArenaRateLimitStatus {
  remaining: number | null;
  /** Epoch milliseconds. */
  resetAt: number | null;
}

export interface ArenaPage<T> {
  items: T[];
  meta: ArenaPageMeta;
  rateLimit: ArenaRateLimitStatus;
}

export interface ArenaChannelPage extends ArenaPage<ArenaChannel> {
  /** Entries in the list that weren't valid channels. */
  skipped: number;
}

export type ArenaContentSort =
  | 'position_asc'
  | 'position_desc'
  | 'created_at_asc'
  | 'created_at_desc'
  | 'updated_at_asc'
  | 'updated_at_desc';

// ---------------------------------------------------------------- errors

export type ArenaErrorKind =
  | 'missingToken'
  | 'unauthorized'
  | 'premiumRequired'
  | 'forbidden'
  | 'rateLimited'
  | 'notFound'
  | 'http'
  | 'network'
  | 'malformed'
  | 'aborted';

export class ArenaError extends Error {
  readonly kind: ArenaErrorKind;
  /** HTTP status, when the error came from a response. */
  readonly status: number | null;
  /** For `rateLimited`: how long to wait before retrying, when the API said. */
  readonly retryAfterMs: number | null;
  /** For `rateLimited`: epoch milliseconds when the budget resets, when the API said. */
  readonly resetAt: number | null;

  constructor(
    kind: ArenaErrorKind,
    message: string,
    details: { status?: number | null; retryAfterMs?: number | null; resetAt?: number | null } = {},
  ) {
    super(message);
    this.name = 'ArenaError';
    this.kind = kind;
    this.status = details.status ?? null;
    this.retryAfterMs = details.retryAfterMs ?? null;
    this.resetAt = details.resetAt ?? null;
  }
}

export function isArenaError(value: unknown): value is ArenaError {
  return value instanceof ArenaError;
}

// ------------------------------------------------------- validation helpers

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return { ...value };
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Reads a documented-nullable field: undefined/null → null, a valid value →
 * the value, anything else → `invalid` so the caller can reject the record.
 */
const INVALID = Symbol('invalid');
function nullable<T>(value: unknown, guard: (v: unknown) => v is T): T | null | typeof INVALID {
  if (value === undefined || value === null) return null;
  return guard(value) ? value : INVALID;
}

function webUrl(value: unknown, protocols: readonly string[] = ['https:']): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  return protocols.includes(new URL(value).protocol) ? value : null;
}

function versionSrc(value: unknown): string | null {
  const record = asRecord(value);
  return record ? webUrl(record.src) : null;
}

/** Maps a declared content type to a library type; `image/jpg` and parameters are tolerated. */
export function normalizeArenaContentType(value: unknown): LibraryImageMimeType | null {
  if (typeof value !== 'string') return null;
  const base = value.split(';')[0].trim().toLowerCase();
  const normalized = base === 'image/jpg' || base === 'image/pjpeg' ? 'image/jpeg' : base;
  return isLibraryImageMimeType(normalized) ? normalized : null;
}

const CHANNEL_VISIBILITIES: readonly ArenaChannelVisibility[] = ['public', 'private', 'closed'];
const BLOCK_STATES: readonly ArenaBlockState[] = ['processing', 'available', 'failed'];

function isChannelVisibility(value: unknown): value is ArenaChannelVisibility {
  return typeof value === 'string' && (CHANNEL_VISIBILITIES as readonly string[]).includes(value);
}

function isBlockState(value: unknown): value is ArenaBlockState {
  return typeof value === 'string' && (BLOCK_STATES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------- parsers

export function parseArenaMe(value: unknown): ArenaMe | null {
  const record = asRecord(value);
  if (!record) return null;
  const { id, slug, name, tier } = record;
  if (!isPositiveInt(id) || !isNonEmptyString(slug) || typeof name !== 'string' || !isNonEmptyString(tier)) return null;
  // Deliberately drops email, avatar, and counts: the UI needs none of them.
  return { id, slug, name, tier };
}

export function parseArenaChannel(value: unknown): ArenaChannel | null {
  const record = asRecord(value);
  if (!record || record.type !== 'Channel') return null;
  const { id, slug, title, visibility } = record;
  if (!isPositiveInt(id) || !isNonEmptyString(slug) || typeof title !== 'string' || !isChannelVisibility(visibility)) {
    return null;
  }
  const counts = asRecord(record.counts);
  if (!counts) return null;
  const { blocks, channels, contents } = counts;
  if (!isNonNegativeInt(blocks) || !isNonNegativeInt(channels) || !isNonNegativeInt(contents)) return null;
  return { id, slug, title, visibility, counts: { blocks, channels, contents } };
}

export function parseArenaPageMeta(value: unknown): ArenaPageMeta | null {
  const record = asRecord(value);
  if (!record) return null;
  const { current_page: currentPage, total_pages: totalPages, has_more_pages: hasMore } = record;
  if (!isPositiveInt(currentPage) || !isNonNegativeInt(totalPages) || typeof hasMore !== 'boolean') return null;
  const totalCount = nullable(record.total_count, isNonNegativeInt);
  const nextPage = nullable(record.next_page, isPositiveInt);
  if (totalCount === INVALID || nextPage === INVALID) return null;
  return {
    currentPage,
    totalPages,
    totalCount,
    hasMore,
    // `next_page` is optional in the schema; fall back to the arithmetic only
    // when the API says more pages exist.
    nextPage: hasMore ? (nextPage !== null ? nextPage : currentPage + 1) : null,
  };
}

type OriginalResult =
  | { ok: true; original: ArenaImageBlock['original'] }
  | { ok: false; reason: ArenaUnsupportedReason };

function parseOriginal(
  file: Record<string, unknown>,
  urlKey: 'src' | 'url',
  state: ArenaBlockState,
  withDimensions: boolean,
): OriginalResult {
  const contentType = normalizeArenaContentType(file.content_type);
  if (contentType === null) return { ok: false, reason: 'unsupportedFormat' };
  const url = webUrl(file[urlKey]);
  if (url === null) {
    // A block still processing may not have its original yet.
    return { ok: false, reason: state === 'available' ? 'malformed' : 'notReady' };
  }
  const filename = nullable(file.filename, isNonEmptyString);
  const bytes = nullable(file.file_size, isNonNegativeInt);
  const width = withDimensions ? nullable(file.width, isPositiveInt) : null;
  const height = withDimensions ? nullable(file.height, isPositiveInt) : null;
  if (filename === INVALID || bytes === INVALID || width === INVALID || height === INVALID) {
    return { ok: false, reason: 'malformed' };
  }
  return { ok: true, original: { url, contentType, filename, width, height, bytes } };
}

/**
 * Classifies one entry of a channel's contents (or search results). Nothing is
 * dropped: entries that aren't importable images or navigable channels come
 * back as `unsupported` with a reason the UI can show.
 */
export function parseArenaContentEntry(value: unknown): ArenaContentEntry {
  const record = asRecord(value);
  const blockType = record && typeof record.type === 'string' ? record.type : 'unknown';
  const id = record && isPositiveInt(record.id) ? record.id : null;
  const rawTitle = record ? nullable(record.title, (v): v is string => typeof v === 'string') : INVALID;
  const title = rawTitle === INVALID ? null : rawTitle;
  const image = record ? asRecord(record.image) : null;
  const thumbUrl = image ? versionSrc(image.square) : null;
  const unsupported = (reason: ArenaUnsupportedReason): ArenaContentEntry => ({
    kind: 'unsupported',
    id,
    blockType,
    title,
    reason,
    thumbUrl,
  });

  if (!record || id === null || rawTitle === INVALID) return unsupported('malformed');

  if (blockType === 'Channel') {
    const channel = parseArenaChannel(record);
    return channel ? { kind: 'channel', channel } : unsupported('malformed');
  }

  if (blockType !== 'Image' && blockType !== 'Embed' && blockType !== 'Attachment') return unsupported('unsupportedType');
  if (!isBlockState(record.state)) return unsupported('malformed');
  const state = record.state;

  let result: OriginalResult;
  if (blockType === 'Attachment') {
    // An attachment's `image` is a rendered preview (for example a PDF's first
    // page), not the file, so only the attachment itself can be the original.
    const attachment = asRecord(record.attachment);
    if (!attachment) return unsupported('malformed');
    result = parseOriginal(attachment, 'url', state, false);
  } else if (image) {
    // Image blocks and Embeds both keep their original in `image.src`. GIPHY
    // embeds store a full GIF copy there, with null width/height.
    result = parseOriginal(image, 'src', state, true);
  } else {
    // Embeds without a stored image are video/audio players; Image blocks must have one.
    result = { ok: false, reason: blockType === 'Image' ? (state === 'available' ? 'malformed' : 'notReady') : 'unsupportedFormat' };
  }
  if (result.ok === false) return unsupported(result.reason);

  const source = asRecord(record.source);
  const embed = asRecord(record.embed);
  const sourceUrl = (source ? webUrl(source.url, ['https:', 'http:']) : null) ?? (embed ? webUrl(embed.source_url, ['https:', 'http:']) : null);

  return {
    kind: 'image',
    block: {
      id,
      title,
      state,
      original: result.original,
      thumbUrl,
      previewUrl: image ? versionSrc(image.medium) ?? versionSrc(image.large) : null,
      sourceUrl,
    },
  };
}

function parseListEnvelope(value: unknown): { data: unknown[]; meta: ArenaPageMeta } | null {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.data)) return null;
  const meta = parseArenaPageMeta(record.meta);
  if (!meta) return null;
  return { data: record.data, meta };
}

// ------------------------------------------------------------- refs & search

const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;
// First path segments on are.na that are app routes, not user profiles.
const NON_CHANNEL_ROOTS = new Set(['block', 'blocks', 'settings', 'search', 'explore', 'about', 'notifications', 'feed']);

/**
 * Extracts a channel slug (or numeric id) from `are.na/<user>/<slug>` links,
 * with or without protocol, `www.`, trailing slash, query, or hash, or from a
 * bare slug. Returns null for anything else.
 */
export function parseChannelRef(input: string): string | null {
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text || text.length > 2048 || /\s/.test(text)) return null;
  if (SLUG_PATTERN.test(text)) return text;

  const candidate = /^(www\.)?are\.na\//i.test(text) ? `https://${text}` : text;
  if (!URL.canParse(candidate)) return null;
  const url = new URL(candidate);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'are.na' && host !== 'www.are.na') return null;

  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.length !== 2) return null;
  const [user, slug] = segments;
  if (NON_CHANNEL_ROOTS.has(user.toLowerCase())) return null;
  return SLUG_PATTERN.test(user) && SLUG_PATTERN.test(slug) ? slug : null;
}

/** Search is a Premium feature; free (and guest) accounts get a 403. */
export function arenaCanSearch(me: Pick<ArenaMe, 'tier'>): boolean {
  return me.tier !== 'free' && me.tier !== 'guest';
}

// ------------------------------------------------------------- import glue

export interface ArenaImportCandidate extends RemoteImageCandidate {
  block: ArenaImageBlock;
  channelSlug: string;
}

/** Only `available` blocks have a settled original worth downloading. */
export function isArenaBlockImportable(block: ArenaImageBlock): boolean {
  return block.state === 'available';
}

export function arenaImportCandidate(block: ArenaImageBlock, channelSlug: string): ArenaImportCandidate {
  return { url: block.original.url, block, channelSlug };
}

export function arenaProvenance(block: ArenaImageBlock, channelSlug: string): VirtualFolderItemProvenance {
  return {
    provider: 'arena',
    blockId: String(block.id),
    channelSlug,
    title: block.title ?? '',
    sourceUrl: block.sourceUrl,
  };
}

/** Display name for a folder item; `folderToFiles` sanitizes it and fixes the extension. */
export function arenaItemName(block: ArenaImageBlock): string {
  const title = block.title !== null ? block.title.trim() : '';
  if (title) return title;
  return block.original.filename !== null ? block.original.filename : `arena-${block.id}`;
}

export function arenaFolderItem(block: ArenaImageBlock, channelSlug: string, contentHash: string): NewVirtualFolderItem {
  return { contentHash, name: arenaItemName(block), provenance: arenaProvenance(block, channelSlug) };
}

// ----------------------------------------------------------------- client

export type ArenaFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface ArenaClientOptions {
  /** Defaults to the global fetch, resolved per request. */
  fetch?: ArenaFetch;
  /** Defaults to the stored Are.na credential. */
  getToken?: () => string | null;
  now?: () => number;
}

export interface ArenaRequestOptions {
  signal?: AbortSignal;
}

export interface ArenaClient {
  getMe(options?: ArenaRequestOptions): Promise<ArenaMe>;
  /** Takes `me` (from `getMe`) so paging never costs a hidden `/me` read and can't mix identities after a token swap. */
  listMyChannels(me: Pick<ArenaMe, 'id'>, page?: number, options?: ArenaRequestOptions & { per?: number }): Promise<ArenaChannelPage>;
  getChannel(slugOrId: string | number, options?: ArenaRequestOptions): Promise<ArenaChannel>;
  listChannelContents(
    slugOrId: string | number,
    page?: number,
    per?: number,
    options?: ArenaRequestOptions & { sort?: ArenaContentSort },
  ): Promise<ArenaPage<ArenaContentEntry>>;
  /** Rejects with `premiumRequired` without a request when `me.tier` can't search. */
  searchImages(me: Pick<ArenaMe, 'tier'>, query: string, page?: number, options?: ArenaRequestOptions & { per?: number }): Promise<ArenaPage<ArenaContentEntry>>;
}

function assertPage(page: number): void {
  if (!Number.isInteger(page) || page < 1) throw new RangeError(`Page must be a positive integer (got ${page}).`);
}

function clampPer(per: number): number {
  if (!Number.isInteger(per) || per < 1) throw new RangeError(`Items per page must be a positive integer (got ${per}).`);
  return Math.min(per, ARENA_MAX_PER_PAGE);
}

function pathId(slugOrId: string | number): string {
  const value = String(slugOrId).trim();
  if (!value) throw new RangeError('A channel slug or id is required.');
  return encodeURIComponent(value);
}

function redact(text: string, token: string): string {
  const scrubbed = token ? text.split(token).join('[redacted]') : text;
  return scrubbed.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}

function abortedError(): ArenaError {
  return new ArenaError('aborted', 'The Are.na request was cancelled.');
}

function headerInt(headers: Headers, name: string): number | null {
  const value = headers.get(name);
  return value !== null && /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
}

function rateLimitStatus(headers: Headers): ArenaRateLimitStatus {
  const reset = headerInt(headers, 'x-ratelimit-reset');
  return { remaining: headerInt(headers, 'x-ratelimit-remaining'), resetAt: reset !== null ? reset * 1000 : null };
}

/** Prefers `Retry-After` (seconds or HTTP date), then `X-RateLimit-Reset` (Unix seconds), then the body's `retry_after`. */
function retryTiming(headers: Headers, body: unknown, now: number): { retryAfterMs: number | null; resetAt: number | null } {
  let retryAfterMs: number | null = null;
  const retryAfter = headers.get('retry-after');
  if (retryAfter !== null) {
    const trimmed = retryAfter.trim();
    if (/^\d+$/.test(trimmed)) retryAfterMs = Number(trimmed) * 1000;
    else if (!Number.isNaN(Date.parse(trimmed))) retryAfterMs = Math.max(0, Date.parse(trimmed) - now);
  }
  const reset = headerInt(headers, 'x-ratelimit-reset');
  let resetAt = reset !== null ? reset * 1000 : null;
  if (retryAfterMs === null && resetAt !== null) retryAfterMs = Math.max(0, resetAt - now);
  if (retryAfterMs === null) {
    const error = asRecord(asRecord(body)?.error);
    if (error && isNonNegativeInt(error.retry_after)) retryAfterMs = error.retry_after * 1000;
  }
  if (resetAt === null && retryAfterMs !== null) resetAt = now + retryAfterMs;
  return { retryAfterMs, resetAt };
}

/** The API's own explanation, from `details.message` or `error`, for display. */
function serverMessage(body: unknown): string | null {
  const record = asRecord(body);
  if (!record) return null;
  const details = asRecord(record.details);
  if (details && isNonEmptyString(details.message)) return details.message;
  if (isNonEmptyString(record.error)) return record.error;
  const error = asRecord(record.error);
  return error && isNonEmptyString(error.message) ? error.message : null;
}

function formatWait(ms: number | null): string {
  if (ms === null) return 'Try again in a minute.';
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  return `Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`;
}

export function createArenaClient(options: ArenaClientOptions = {}): ArenaClient {
  const readToken = options.getToken ?? (() => getStoredToken('arena'));
  const now = options.now ?? Date.now;
  // Resolved per call (and bound) so importing this module never requires a
  // global fetch, and the browser doesn't throw "Illegal invocation".
  const doFetch: ArenaFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function request(path: string, query: Record<string, string | number>, signal: AbortSignal | undefined): Promise<{ body: unknown; headers: Headers }> {
    const token = readToken();
    if (!token) throw new ArenaError('missingToken', 'Connect an Are.na account in Settings first.');
    if (signal?.aborted) throw abortedError();

    const url = new URL(`${ARENA_API_BASE}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));

    let response: Response;
    try {
      response = await doFetch(url.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        // Bearer auth only; cookies and the referrer have no business here.
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw abortedError();
      // fetch is the network boundary: any rejection is a transport failure.
      // The cause isn't attached because its contents aren't under our control.
      const detail = error instanceof Error && error.message ? ` (${redact(error.message, token)})` : '';
      throw new ArenaError('network', `Couldn't reach Are.na${detail}. Check your connection and try again.`);
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw abortedError();
      if (!response.ok) text = '';
      else {
        const detail = error instanceof Error && error.message ? ` (${redact(error.message, token)})` : '';
        throw new ArenaError('network', `The Are.na response was interrupted${detail}.`);
      }
    }
    if (signal?.aborted) throw abortedError();

    let body: unknown = null;
    let parsed = false;
    if (text) {
      try {
        body = JSON.parse(text);
        parsed = true;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }

    if (!response.ok) {
      const status = response.status;
      const message = serverMessage(body);
      const said = message ? ` Are.na said: “${redact(message, token)}”` : '';
      switch (status) {
        case 401:
          throw new ArenaError('unauthorized', 'Are.na rejected the access token. Reconnect with a valid personal access token.', { status });
        case 403:
          if (message !== null && /premium/i.test(message)) {
            throw new ArenaError('premiumRequired', 'This needs an Are.na Premium subscription.', { status });
          }
          throw new ArenaError('forbidden', `This Are.na account can't access that.${said}`, { status });
        case 404:
          throw new ArenaError('notFound', "That Are.na channel or page doesn't exist, or this account can't see it.", { status });
        case 429: {
          const timing = retryTiming(response.headers, body, now());
          throw new ArenaError('rateLimited', `Are.na's request limit was reached. ${formatWait(timing.retryAfterMs)}`, { status, ...timing });
        }
        default:
          throw new ArenaError('http', `Are.na returned HTTP ${status}.${said}`, { status });
      }
    }

    if (!parsed) throw new ArenaError('malformed', 'Are.na sent a response that isn’t valid JSON.', { status: response.status });
    return { body, headers: response.headers };
  }

  function malformed(what: string): ArenaError {
    return new ArenaError('malformed', `Are.na sent an unexpected ${what} response.`);
  }

  return {
    async getMe(requestOptions = {}) {
      const { body } = await request('/me', {}, requestOptions.signal);
      const me = parseArenaMe(body);
      if (!me) throw malformed('account');
      return me;
    },

    async listMyChannels(me, page = 1, requestOptions = {}) {
      assertPage(page);
      const per = clampPer(requestOptions.per ?? ARENA_DEFAULT_PER_PAGE);
      const { body, headers } = await request(
        `/users/${pathId(me.id)}/contents`,
        { type: 'Channel', per, page, sort: 'updated_at_desc' },
        requestOptions.signal,
      );
      const envelope = parseListEnvelope(body);
      if (!envelope) throw malformed('channel list');
      const items: ArenaChannel[] = [];
      for (const entry of envelope.data) {
        const channel = parseArenaChannel(entry);
        if (channel) items.push(channel);
      }
      return { items, meta: envelope.meta, rateLimit: rateLimitStatus(headers), skipped: envelope.data.length - items.length };
    },

    async getChannel(slugOrId, requestOptions = {}) {
      const { body } = await request(`/channels/${pathId(slugOrId)}`, {}, requestOptions.signal);
      const channel = parseArenaChannel(body);
      if (!channel) throw malformed('channel');
      return channel;
    },

    async listChannelContents(slugOrId, page = 1, per = ARENA_DEFAULT_PER_PAGE, requestOptions = {}) {
      assertPage(page);
      const query: Record<string, string | number> = { per: clampPer(per), page };
      if (requestOptions.sort) query.sort = requestOptions.sort;
      const { body, headers } = await request(`/channels/${pathId(slugOrId)}/contents`, query, requestOptions.signal);
      const envelope = parseListEnvelope(body);
      if (!envelope) throw malformed('channel contents');
      return { items: envelope.data.map(parseArenaContentEntry), meta: envelope.meta, rateLimit: rateLimitStatus(headers) };
    },

    async searchImages(me, query, page = 1, requestOptions = {}) {
      if (!arenaCanSearch(me)) throw new ArenaError('premiumRequired', 'Searching Are.na needs a Premium subscription.');
      const trimmed = query.trim();
      if (!trimmed) throw new RangeError('A search query is required.');
      assertPage(page);
      const per = clampPer(requestOptions.per ?? ARENA_DEFAULT_PER_PAGE);
      const { body, headers } = await request(
        '/search',
        // Embeds are included because GIPHY embeds carry a GIF original; `ext`
        // would exclude them (it only filters Image and Attachment blocks).
        { query: trimmed, type: 'Image,Embed,Attachment', per, page },
        requestOptions.signal,
      );
      const envelope = parseListEnvelope(body);
      if (!envelope) throw malformed('search');
      return { items: envelope.data.map(parseArenaContentEntry), meta: envelope.meta, rateLimit: rateLimitStatus(headers) };
    },
  };
}

export const arena: ArenaClient = createArenaClient();

// ------------------------------------------------------- stale-page guard

export type LatestResult<T> = { stale: false; value: T } | { stale: true };

export interface LatestRequest {
  /**
   * Runs `task`, aborting whatever this guard ran before. Resolves
   * `{ stale: true }` instead of the value, or instead of rejecting, once a
   * newer run has started or `cancel` was called: a superseded page must never
   * land in the UI, and its abort is expected rather than an error.
   */
  run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<LatestResult<T>>;
  /** Aborts the current run and marks it stale (for unmount or navigation away). */
  cancel(): void;
}

export function createLatestRequest(): LatestRequest {
  let generation = 0;
  let controller: AbortController | null = null;

  return {
    async run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<LatestResult<T>> {
      controller?.abort();
      const own = new AbortController();
      controller = own;
      generation += 1;
      const mine = generation;
      try {
        const value = await task(own.signal);
        return mine === generation ? { stale: false, value } : { stale: true };
      } catch (error) {
        if (mine !== generation) return { stale: true };
        throw error;
      } finally {
        if (controller === own) controller = null;
      }
    },
    cancel() {
      generation += 1;
      controller?.abort();
      controller = null;
    },
  };
}
