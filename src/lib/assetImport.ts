import { GifReader } from 'omggif';
import type { LibraryImageMimeType } from '../types';
import { assetRepository, sha256Hex, type AssetRepository } from './assetRepository';

// Provider-neutral download → validate → store pipeline. Providers supply
// candidate URLs and a host allowlist; the network itself is injected as
// `fetchBytes` so this module stays testable and free of provider details.

export const MAX_BYTES_PER_FILE = 20 * 1024 * 1024;
export const MAX_PIXELS_PER_SIDE = 2048;
export const MAX_FRAMES_PER_FILE = 500;
export const MAX_CONCURRENT_DOWNLOADS = 2;

export interface RemoteImageCandidate {
  url: string;
}

export interface FetchedResponse {
  status: number;
  /** Final URL after redirects; re-checked against the allowlist. */
  url: string;
  header(name: string): string | null;
  /**
   * Reads the body, resolving null as soon as it exceeds `maxBytes`. Adapters
   * must stop reading at that point rather than buffer the rest.
   */
  readBody(maxBytes: number): Promise<Uint8Array | null>;
}

/** Must reject (or settle promptly) when `signal` aborts. */
export type FetchBytes = (url: string, init: { signal: AbortSignal }) => Promise<FetchedResponse>;

export interface ImportedAsset {
  contentHash: string;
  mimeType: LibraryImageMimeType;
  byteSize: number;
  width: number;
  height: number;
  animated: boolean;
  /** GIF frame count from omggif; 1 for static formats and null for animated WebP (not counted). */
  frameCount: number | null;
}

export type SizeLimit = 'bytes' | 'dimensions' | 'frames';

export type RemoteImportResult<C extends RemoteImageCandidate> =
  | { kind: 'ok'; candidate: C; asset: ImportedAsset }
  | { kind: 'disallowedUrl'; candidate: C; detail: string }
  | { kind: 'unsupportedType'; candidate: C; detail: string }
  | { kind: 'tooLarge'; candidate: C; limit: SizeLimit; detail: string }
  /** The host answered with an HTML page or a WAF action instead of an image (for example an AWS WAF challenge). */
  | { kind: 'blocked'; candidate: C; detail: string }
  | { kind: 'http'; candidate: C; status: number }
  | { kind: 'network'; candidate: C; detail: string }
  | { kind: 'aborted'; candidate: C };

export interface ImportProgress<C extends RemoteImageCandidate> {
  completed: number;
  total: number;
  index: number;
  result: RemoteImportResult<C>;
}

export interface ImportRemoteImagesOptions<C extends RemoteImageCandidate> {
  fetchBytes: FetchBytes;
  /** Exact hostnames that may be fetched, for example `d2w9rnfcy7mm78.cloudfront.net`. */
  allowedHosts: readonly string[];
  signal?: AbortSignal;
  onProgress?: (progress: ImportProgress<C>) => void;
  repository?: AssetRepository;
  readCached?: (candidate: C) => Promise<Blob | undefined>;
  relieveQuota?: () => Promise<void>;
}

// ------------------------------------------------------------- URL policy

export function checkUrlAllowed(url: string, allowedHosts: readonly string[]): string | null {
  if (!URL.canParse(url)) return 'The image address is not a valid URL.';
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') return `Only HTTPS image addresses are allowed (got ${parsed.protocol}).`;
  if (parsed.username || parsed.password) return 'Image addresses with embedded credentials are not allowed.';
  if (parsed.port && parsed.port !== '443') return `Image host ${parsed.hostname} uses a non-standard port.`;
  const hosts = new Set(allowedHosts.map((host) => host.toLowerCase()));
  if (!hosts.has(parsed.hostname.toLowerCase())) return `Image host ${parsed.hostname} is not on the allowlist.`;
  return null;
}

// ---------------------------------------------------- format inspection

const ASCII = (bytes: Uint8Array, start: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(start, start + length));

/** Identifies the image format from its leading bytes, ignoring any declared Content-Type. */
export function sniffImageType(bytes: Uint8Array): LibraryImageMimeType | null {
  if (bytes.length >= 6 && (ASCII(bytes, 0, 6) === 'GIF87a' || ASCII(bytes, 0, 6) === 'GIF89a')) return 'image/gif';
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && ASCII(bytes, 0, 4) === 'RIFF' && ASCII(bytes, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

/** True for a body that starts like an HTML document (a WAF challenge served with a misleading type). */
export function looksLikeHtml(bytes: Uint8Array): boolean {
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  while (start < bytes.length && (bytes[start] === 0x20 || (bytes[start] >= 0x09 && bytes[start] <= 0x0d))) start += 1;
  const head = ASCII(bytes, start, 15).toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<head') || head.startsWith('<body');
}

interface ImageHeaderInfo {
  width: number;
  height: number;
  animated: boolean;
  frameCount: number | null;
}

type InspectResult = { ok: true; info: ImageHeaderInfo } | { ok: false; detail: string };

const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u24le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

function inspectGif(bytes: Uint8Array): InspectResult {
  // omggif walks every frame descriptor without decoding pixels, so the frame
  // count is cheap. Full decoding (parseGifFile) stays in the mode import path.
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch (error) {
    // omggif signals malformed input only by throwing plain Errors.
    return { ok: false, detail: `The GIF is malformed (${error instanceof Error ? error.message : 'unreadable'}).` };
  }
  const frameCount = reader.numFrames();
  if (frameCount < 1) return { ok: false, detail: 'The GIF has no frames.' };
  return { ok: true, info: { width: reader.width, height: reader.height, animated: frameCount > 1, frameCount } };
}

function inspectPng(bytes: Uint8Array): InspectResult {
  if (bytes.length < 24 || ASCII(bytes, 12, 4) !== 'IHDR') return { ok: false, detail: 'The PNG header is missing or truncated.' };
  return { ok: true, info: { width: u32be(bytes, 16), height: u32be(bytes, 20), animated: false, frameCount: 1 } };
}

function inspectJpeg(bytes: Uint8Array): InspectResult {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return { ok: false, detail: 'The JPEG marker stream is malformed.' };
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset += 1; // fill byte
      continue;
    }
    // Standalone markers carry no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    const length = u16be(bytes, offset + 2);
    if (length < 2) return { ok: false, detail: 'The JPEG marker stream is malformed.' };
    const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isStartOfFrame) {
      if (offset + 9 > bytes.length) break;
      return { ok: true, info: { height: u16be(bytes, offset + 5), width: u16be(bytes, offset + 7), animated: false, frameCount: 1 } };
    }
    if (marker === 0xda || marker === 0xd9) break; // scan data or end before any frame header
    offset += 2 + length;
  }
  return { ok: false, detail: 'The JPEG has no frame header.' };
}

function inspectWebp(bytes: Uint8Array): InspectResult {
  if (bytes.length < 30) return { ok: false, detail: 'The WebP header is truncated.' };
  const chunk = ASCII(bytes, 12, 4);
  if (chunk === 'VP8X') {
    const animated = (bytes[20] & 0x02) !== 0;
    return { ok: true, info: { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1, animated, frameCount: animated ? null : 1 } };
  }
  if (chunk === 'VP8 ') {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return { ok: false, detail: 'The WebP (lossy) header is malformed.' };
    return { ok: true, info: { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff, animated: false, frameCount: 1 } };
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) return { ok: false, detail: 'The WebP (lossless) header is malformed.' };
    const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
    return { ok: true, info: { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, animated: false, frameCount: 1 } };
  }
  return { ok: false, detail: `The WebP container has an unknown first chunk "${chunk.replace(/[^\x20-\x7e]/g, '?')}".` };
}

export function inspectImage(bytes: Uint8Array, mimeType: LibraryImageMimeType): InspectResult {
  switch (mimeType) {
    case 'image/gif': return inspectGif(bytes);
    case 'image/png': return inspectPng(bytes);
    case 'image/jpeg': return inspectJpeg(bytes);
    case 'image/webp': return inspectWebp(bytes);
  }
}

// ---------------------------------------------------------------- import

function isHtmlContentType(contentType: string | null): boolean {
  return contentType !== null && /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(contentType);
}

class ImportAborted extends Error {
  constructor() {
    super('Import aborted');
    this.name = 'ImportAborted';
  }
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new ImportAborted());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new ImportAborted());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** Shared capped read and header validation for previews and imports. */
export async function downloadImage<C extends RemoteImageCandidate>(
  candidate: C,
  fetchBytes: FetchBytes,
  allowedHosts: readonly string[],
  signal: AbortSignal,
): Promise<Exclude<RemoteImportResult<C>, { kind: 'ok' }> | (
  { kind: 'image'; bytes: ArrayBuffer; mimeType: LibraryImageMimeType } & ImageHeaderInfo
)> {
  const urlProblem = checkUrlAllowed(candidate.url, allowedHosts);
  if (urlProblem) return { kind: 'disallowedUrl', candidate, detail: urlProblem };

  let response: FetchedResponse;
  try {
    response = await raceAbort(fetchBytes(candidate.url, { signal }), signal);
  } catch (error) {
    if (error instanceof ImportAborted || signal.aborted) throw new ImportAborted();
    // fetchBytes is the network boundary: any rejection there is a transport failure.
    return { kind: 'network', candidate, detail: error instanceof Error ? error.message : 'The download failed.' };
  }

  const redirectProblem = checkUrlAllowed(response.url, allowedHosts);
  if (redirectProblem) return { kind: 'disallowedUrl', candidate, detail: `Redirected: ${redirectProblem}` };

  const wafAction = response.header('x-amzn-waf-action');
  if (wafAction) {
    return { kind: 'blocked', candidate, detail: `The image host answered with a WAF ${wafAction} instead of the image.` };
  }
  if (response.status < 200 || response.status > 299) return { kind: 'http', candidate, status: response.status };
  if (isHtmlContentType(response.header('content-type'))) {
    return { kind: 'blocked', candidate, detail: 'The image host returned a web page (likely a bot challenge) instead of the image.' };
  }

  const declaredLength = Number(response.header('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BYTES_PER_FILE) {
    return { kind: 'tooLarge', candidate, limit: 'bytes', detail: `The file is larger than ${MAX_BYTES_PER_FILE / (1024 * 1024)} MiB.` };
  }

  let body: Uint8Array | null;
  try {
    body = await raceAbort(response.readBody(MAX_BYTES_PER_FILE), signal);
  } catch (error) {
    if (error instanceof ImportAborted || signal.aborted) throw new ImportAborted();
    return { kind: 'network', candidate, detail: error instanceof Error ? error.message : 'The download was interrupted.' };
  }
  if (body === null || body.byteLength > MAX_BYTES_PER_FILE) {
    return { kind: 'tooLarge', candidate, limit: 'bytes', detail: `The file is larger than ${MAX_BYTES_PER_FILE / (1024 * 1024)} MiB.` };
  }

  const mimeType = sniffImageType(body);
  if (!mimeType) {
    if (looksLikeHtml(body)) {
      return { kind: 'blocked', candidate, detail: 'The image host returned a web page (likely a bot challenge) instead of the image.' };
    }
    return { kind: 'unsupportedType', candidate, detail: 'The file is not a GIF, PNG, JPEG, or WebP image.' };
  }

  const inspected = inspectImage(body, mimeType);
  if (inspected.ok === false) return { kind: 'unsupportedType', candidate, detail: inspected.detail };
  const { width, height, frameCount } = inspected.info;
  if (width < 1 || height < 1) return { kind: 'unsupportedType', candidate, detail: 'The image has zero width or height.' };
  if (width > MAX_PIXELS_PER_SIDE || height > MAX_PIXELS_PER_SIDE) {
    return { kind: 'tooLarge', candidate, limit: 'dimensions', detail: `The image is ${width}×${height}; the limit is ${MAX_PIXELS_PER_SIDE} px per side.` };
  }
  if (frameCount !== null && frameCount > MAX_FRAMES_PER_FILE) {
    return { kind: 'tooLarge', candidate, limit: 'frames', detail: `The GIF has ${frameCount} frames; the limit is ${MAX_FRAMES_PER_FILE}.` };
  }

  // Copy into a fresh ArrayBuffer so the stored bytes don't alias an
  // adapter-owned buffer (or a larger one the body is a view into).
  const bytes = body.slice().buffer;
  return { kind: 'image', bytes, mimeType, ...inspected.info };
}

/**
 * Downloads, validates, and stores candidates, at most two at a time. Results
 * are in input order. Aborting is all-or-nothing: every asset this call newly
 * stored is removed again, and items that had succeeded are reported as
 * `aborted` (superseding any `ok` already sent to `onProgress`).
 */
export async function importRemoteImages<C extends RemoteImageCandidate>(
  candidates: readonly C[],
  options: ImportRemoteImagesOptions<C>,
): Promise<RemoteImportResult<C>[]> {
  const repository = options.repository ?? assetRepository;
  const internal = new AbortController();
  const signal = internal.signal;
  const forwardAbort = () => internal.abort();
  if (options.signal?.aborted) internal.abort();
  options.signal?.addEventListener('abort', forwardAbort, { once: true });

  const results: (RemoteImportResult<C> | undefined)[] = new Array(candidates.length);
  const created = new Set<string>();
  let fatal: { error: unknown } | null = null;
  let next = 0;
  let completed = 0;

  async function importOne(candidate: C): Promise<RemoteImportResult<C>> {
    const fetchImage: FetchBytes = async (url, init) => {
      const cached = await options.readCached?.(candidate);
      signal.throwIfAborted();
      if (!cached) return options.fetchBytes(url, init);
      return {
        url, status: 200,
        header: (name) => name === 'content-length' ? String(cached.size) : null,
        readBody: async (limit) => cached.size > limit ? null : new Uint8Array(await cached.arrayBuffer()),
      };
    };
    const downloaded = await downloadImage(candidate, options.readCached ? fetchImage : options.fetchBytes, options.allowedHosts, signal);
    if (downloaded.kind !== 'image') return downloaded;
    const { bytes, mimeType, width, height, animated, frameCount } = downloaded;
    const hash = await sha256Hex(bytes);
    if (signal.aborted) throw new ImportAborted();
    const existed = await repository.has(hash);
    const put = () => repository.put(new Blob([bytes], { type: mimeType }), { mimeType, width, height, animated });
    try {
      await put();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'QuotaExceededError' && options.relieveQuota)) throw error;
      await options.relieveQuota();
      if (signal.aborted) throw new ImportAborted();
      await put();
    }
    if (!existed) created.add(hash);
    return {
      kind: 'ok',
      candidate,
      asset: { contentHash: hash, mimeType, byteSize: bytes.byteLength, width, height, animated, frameCount },
    };
  }

  async function worker(): Promise<void> {
    while (!signal.aborted) {
      const index = next;
      if (index >= candidates.length) return;
      next += 1;
      const candidate = candidates[index];
      let result: RemoteImportResult<C>;
      try {
        result = await importOne(candidate);
      } catch (error) {
        if (error instanceof ImportAborted) return;
        // Storage failures (quota, a closed database) are not per-item
        // outcomes: stop everything and roll back so nothing partial remains.
        fatal = { error };
        internal.abort();
        return;
      }
      results[index] = result;
      completed += 1;
      options.onProgress?.({ completed, total: candidates.length, index, result });
    }
  }

  try {
    const workers = Array.from({ length: Math.min(MAX_CONCURRENT_DOWNLOADS, candidates.length) }, () => worker());
    await Promise.all(workers);
  } finally {
    options.signal?.removeEventListener('abort', forwardAbort);
  }

  if (signal.aborted) {
    for (const hash of created) await repository.remove(hash);
    if (fatal) throw fatal.error;
    return candidates.map((candidate, index) => {
      const result = results[index];
      return result && result.kind !== 'ok' ? result : { kind: 'aborted', candidate };
    });
  }

  return candidates.map((candidate, index) => {
    const result = results[index];
    if (!result) throw new Error(`Import finished without a result for item ${index + 1}.`);
    return result;
  });
}
