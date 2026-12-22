import { IDBFactory } from 'fake-indexeddb';
import { GifWriter } from 'omggif';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_BYTES_PER_FILE,
  MAX_FRAMES_PER_FILE,
  MAX_PIXELS_PER_SIDE,
  checkUrlAllowed,
  importRemoteImages,
  inspectImage,
  looksLikeHtml,
  sniffImageType,
  type FetchBytes,
  type FetchedResponse,
  type RemoteImageCandidate,
} from './assetImport';
import { createIdbAssetRepository, sha256Hex, type AssetRepository } from './assetRepository';
import { createLibraryDbOpener } from './libraryDb';

const HOST = 'images.example.test';
const ALLOWED = [HOST];
const url = (name: string) => `https://${HOST}/${name}`;

// ---------------------------------------------------------- fixtures

/** A GIF whose logical screen is width×height, holding `frames` 1×1 frames. */
function makeGif(width: number, height: number, frames: number): Uint8Array {
  const buffer = new Uint8Array(1024 + frames * 64);
  const writer = new GifWriter(buffer, width, height, { palette: [0x000000, 0xffffff], loop: 0 });
  for (let i = 0; i < frames; i += 1) writer.addFrame(0, 0, 1, 1, [i % 2], { delay: 5 });
  return buffer.slice(0, writer.end());
}

function makePng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13], 0);
  bytes.set(new TextEncoder().encode('IHDR'), 12);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  return bytes;
}

function makeJpeg(width: number, height: number): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const sof0 = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return new Uint8Array([0xff, 0xd8, ...app0, 0xff, ...sof0, 0xff, 0xd9]);
}

function makeWebpVp8x(width: number, height: number, animated: boolean): Uint8Array {
  const bytes = new Uint8Array(30);
  const ascii = (text: string, at: number) => bytes.set(new TextEncoder().encode(text), at);
  ascii('RIFF', 0);
  new DataView(bytes.buffer).setUint32(4, 22, true);
  ascii('WEBP', 8);
  ascii('VP8X', 12);
  new DataView(bytes.buffer).setUint32(16, 10, true);
  bytes[20] = animated ? 0x02 : 0;
  const w = width - 1;
  const h = height - 1;
  bytes.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 24);
  return bytes;
}

function makeWebpLossless(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8L'), 0);
  bytes[20] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  new DataView(bytes.buffer).setUint32(21, bits, true);
  return bytes;
}

const html = new TextEncoder().encode('\n  <!DOCTYPE html><html><body>challenge</body></html>');

// ---------------------------------------------------------- fake network

interface RouteSpec {
  status?: number;
  headers?: Record<string, string>;
  body?: Uint8Array;
  finalUrl?: string;
  networkError?: string;
}

function response(spec: RouteSpec, requestUrl: string, readBody = vi.fn()): FetchedResponse {
  const headers = new Map(Object.entries(spec.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const body = spec.body ?? new Uint8Array();
  readBody.mockImplementation(async (maxBytes: number) => (body.byteLength > maxBytes ? null : body));
  return {
    status: spec.status ?? 200,
    url: spec.finalUrl ?? requestUrl,
    header: (name) => headers.get(name.toLowerCase()) ?? null,
    readBody,
  };
}

/** Synchronous-ish fake: every route resolves on the next microtask, honoring abort. */
function fakeFetch(routes: Record<string, RouteSpec>): FetchBytes & { calls: string[] } {
  const calls: string[] = [];
  const fn = async (requestUrl: string, { signal }: { signal: AbortSignal }) => {
    calls.push(requestUrl);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const spec = routes[requestUrl];
    if (!spec) throw new Error(`unexpected fetch ${requestUrl}`);
    if (spec.networkError) throw new TypeError(spec.networkError);
    return response(spec, requestUrl);
  };
  return Object.assign(fn, { calls });
}

interface Deferred {
  url: string;
  resolve: (spec: RouteSpec) => void;
  reject: (error: Error) => void;
}

/** Fake whose responses are released manually, to control completion order. */
function deferredFetch() {
  const pending: Deferred[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchBytes: FetchBytes = (requestUrl, { signal }) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise<FetchedResponse>((resolve, reject) => {
      const settle = () => {
        inFlight -= 1;
      };
      signal.addEventListener('abort', () => {
        settle();
        reject(new DOMException('Aborted', 'AbortError'));
      });
      pending.push({
        url: requestUrl,
        resolve: (spec) => {
          settle();
          resolve(response(spec, requestUrl));
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
    });
  };
  return {
    fetchBytes,
    pending,
    get maxInFlight() {
      return maxInFlight;
    },
    async waitForPending(count: number) {
      await vi.waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(count));
    },
  };
}

// ---------------------------------------------------------- setup

let repository: AssetRepository;

beforeEach(() => {
  const factory = new IDBFactory();
  repository = createIdbAssetRepository({ openDb: createLibraryDbOpener(() => factory) });
});

async function importOne(spec: RouteSpec, name = 'a') {
  const candidate = { url: url(name) };
  const [result] = await importRemoteImages([candidate], {
    fetchBytes: fakeFetch({ [candidate.url]: spec }),
    allowedHosts: ALLOWED,
    repository,
  });
  return result;
}

// ---------------------------------------------------------- format helpers

describe('sniffImageType', () => {
  it('identifies each supported format by magic bytes', () => {
    expect(sniffImageType(makeGif(2, 2, 1))).toBe('image/gif');
    expect(sniffImageType(new TextEncoder().encode('GIF87a......'))).toBe('image/gif');
    expect(sniffImageType(makePng(2, 2))).toBe('image/png');
    expect(sniffImageType(makeJpeg(2, 2))).toBe('image/jpeg');
    expect(sniffImageType(makeWebpVp8x(2, 2, false))).toBe('image/webp');
  });

  it('rejects other content and truncated signatures', () => {
    expect(sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WAVE'))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode('GIF90a'))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });
});

describe('inspectImage', () => {
  it('reads dimensions from each header format', () => {
    expect(inspectImage(makePng(640, 480), 'image/png')).toEqual({ ok: true, info: { width: 640, height: 480, animated: false, frameCount: 1 } });
    expect(inspectImage(makeJpeg(1024, 768), 'image/jpeg')).toEqual({ ok: true, info: { width: 1024, height: 768, animated: false, frameCount: 1 } });
    expect(inspectImage(makeWebpVp8x(300, 200, true), 'image/webp')).toEqual({ ok: true, info: { width: 300, height: 200, animated: true, frameCount: null } });
    expect(inspectImage(makeWebpLossless(123, 45), 'image/webp')).toEqual({ ok: true, info: { width: 123, height: 45, animated: false, frameCount: 1 } });
    expect(inspectImage(makeGif(40, 30, 3), 'image/gif')).toEqual({ ok: true, info: { width: 40, height: 30, animated: true, frameCount: 3 } });
  });

  it('reports malformed headers', () => {
    expect(inspectImage(new TextEncoder().encode('GIF89a'), 'image/gif').ok).toBe(false);
    expect(inspectImage(makePng(2, 2).slice(0, 20), 'image/png').ok).toBe(false);
    expect(inspectImage(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg').ok).toBe(false);
  });
});

describe('looksLikeHtml', () => {
  it('detects HTML documents behind whitespace or a BOM', () => {
    expect(looksLikeHtml(html)).toBe(true);
    expect(looksLikeHtml(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('<html>')]))).toBe(true);
    expect(looksLikeHtml(makePng(1, 1))).toBe(false);
  });
});

describe('checkUrlAllowed', () => {
  it('allows only HTTPS on allowlisted hosts', () => {
    expect(checkUrlAllowed(`https://${HOST}/x.gif`, ALLOWED)).toBeNull();
    expect(checkUrlAllowed(`https://${HOST.toUpperCase()}/x.gif`, ALLOWED)).toBeNull();
    expect(checkUrlAllowed(`http://${HOST}/x.gif`, ALLOWED)).toMatch(/HTTPS/);
    expect(checkUrlAllowed(`https://evil.test/x.gif`, ALLOWED)).toMatch(/allowlist/);
    expect(checkUrlAllowed(`https://${HOST}.evil.test/x.gif`, ALLOWED)).toMatch(/allowlist/);
    expect(checkUrlAllowed(`https://user:pw@${HOST}/x.gif`, ALLOWED)).toMatch(/credentials/);
    expect(checkUrlAllowed(`https://${HOST}:8443/x.gif`, ALLOWED)).toMatch(/port/);
    expect(checkUrlAllowed('data:image/gif;base64,R0lGOD', ALLOWED)).toMatch(/HTTPS/);
    expect(checkUrlAllowed('not a url', ALLOWED)).toMatch(/valid URL/);
  });
});

// ---------------------------------------------------------- import results

describe('importRemoteImages: per-item results', () => {
  it('stores a valid animated GIF and reports its metadata', async () => {
    const gif = makeGif(64, 32, 4);
    const result = await importOne({ headers: { 'content-type': 'image/gif' }, body: gif });
    expect(result).toEqual({
      kind: 'ok',
      candidate: { url: url('a') },
      asset: { contentHash: await sha256Hex(gif), mimeType: 'image/gif', byteSize: gif.byteLength, width: 64, height: 32, animated: true, frameCount: 4 },
    });
    const stored = await repository.get(result.kind === 'ok' ? result.asset.contentHash : '');
    expect(stored?.meta).toMatchObject({ mimeType: 'image/gif', width: 64, height: 32, animated: true });
  });

  it('trusts magic bytes over the declared content type', async () => {
    const result = await importOne({ headers: { 'content-type': 'image/gif' }, body: makePng(10, 10) });
    expect(result.kind === 'ok' && result.asset.mimeType).toBe('image/png');
    expect(result.kind === 'ok' && result.asset.animated).toBe(false);
  });

  it('marks a single-frame GIF as static', async () => {
    const result = await importOne({ body: makeGif(5, 5, 1) });
    expect(result.kind === 'ok' && result.asset.animated).toBe(false);
  });

  it('rejects non-image bytes as unsupportedType without storing anything', async () => {
    const result = await importOne({ headers: { 'content-type': 'image/png' }, body: new TextEncoder().encode('<svg/>') });
    expect(result.kind).toBe('unsupportedType');
    expect(await repository.usage()).toEqual({ count: 0, bytes: 0 });
  });

  it('rejects a corrupt GIF as unsupportedType', async () => {
    const truncated = makeGif(5, 5, 3).slice(0, 30);
    expect((await importOne({ body: truncated })).kind).toBe('unsupportedType');
  });

  it('maps non-2xx responses to http(status)', async () => {
    expect(await importOne({ status: 404, headers: { 'content-type': 'text/plain' } })).toMatchObject({ kind: 'http', status: 404 });
  });

  it('maps fetch rejections to network', async () => {
    expect(await importOne({ networkError: 'Failed to fetch' })).toMatchObject({ kind: 'network', detail: 'Failed to fetch' });
  });

  it('refuses disallowed URLs without fetching them', async () => {
    const fetchBytes = fakeFetch({});
    const [result] = await importRemoteImages([{ url: 'http://images.example.test/a.gif' }], { fetchBytes, allowedHosts: ALLOWED, repository });
    expect(result.kind).toBe('disallowedUrl');
    expect(fetchBytes.calls).toEqual([]);
  });

  it('refuses a redirect off the allowlist', async () => {
    const result = await importOne({ body: makePng(2, 2), finalUrl: 'https://elsewhere.test/a.png' });
    expect(result).toMatchObject({ kind: 'disallowedUrl', detail: expect.stringMatching(/^Redirected/) });
  });
});

describe('importRemoteImages: WAF and HTML responses', () => {
  it('reports an AWS WAF challenge (202 text/html with x-amzn-waf-action) as blocked', async () => {
    const result = await importOne({ status: 202, headers: { 'content-type': 'text/html; charset=utf-8', 'x-amzn-waf-action': 'challenge' }, body: html });
    expect(result).toMatchObject({ kind: 'blocked', detail: expect.stringMatching(/WAF challenge/) });
  });

  it('reports a WAF action on an error status as blocked, not http', async () => {
    expect((await importOne({ status: 405, headers: { 'x-amzn-waf-action': 'captcha' } })).kind).toBe('blocked');
  });

  it('reports a 200 text/html page as blocked', async () => {
    expect((await importOne({ headers: { 'content-type': 'text/html' }, body: html })).kind).toBe('blocked');
  });

  it('reports an HTML body behind an image content type as blocked', async () => {
    expect((await importOne({ headers: { 'content-type': 'image/gif' }, body: html })).kind).toBe('blocked');
  });

  it('stores nothing for blocked responses', async () => {
    await importOne({ headers: { 'content-type': 'text/html' }, body: html });
    expect(await repository.usage()).toEqual({ count: 0, bytes: 0 });
  });
});

describe('importRemoteImages: limits', () => {
  it('exports the documented limits', () => {
    expect(MAX_BYTES_PER_FILE).toBe(20 * 1024 * 1024);
    expect(MAX_PIXELS_PER_SIDE).toBe(2048);
    expect(MAX_FRAMES_PER_FILE).toBe(500);
  });

  it('accepts a body of exactly MAX_BYTES_PER_FILE and rejects one byte more', async () => {
    const exact = new Uint8Array(MAX_BYTES_PER_FILE);
    exact.set(makePng(16, 16));
    expect((await importOne({ body: exact }, 'exact')).kind).toBe('ok');

    const over = new Uint8Array(MAX_BYTES_PER_FILE + 1);
    over.set(makePng(16, 16));
    expect(await importOne({ body: over }, 'over')).toMatchObject({ kind: 'tooLarge', limit: 'bytes' });
  });

  it('rejects an oversized Content-Length before reading the body', async () => {
    const readBody = vi.fn();
    const fetchBytes: FetchBytes = async (requestUrl) =>
      response({ headers: { 'content-length': String(MAX_BYTES_PER_FILE + 1) }, body: makePng(1, 1) }, requestUrl, readBody);
    const [result] = await importRemoteImages([{ url: url('big') }], { fetchBytes, allowedHosts: ALLOWED, repository });
    expect(result).toMatchObject({ kind: 'tooLarge', limit: 'bytes' });
    expect(readBody).not.toHaveBeenCalled();
  });

  it('passes the byte limit to readBody so adapters can stop early', async () => {
    const readBody = vi.fn();
    const fetchBytes: FetchBytes = async (requestUrl) => response({ body: makePng(1, 1) }, requestUrl, readBody);
    await importRemoteImages([{ url: url('a') }], { fetchBytes, allowedHosts: ALLOWED, repository });
    expect(readBody).toHaveBeenCalledWith(MAX_BYTES_PER_FILE);
  });

  it.each([
    ['GIF', (w: number, h: number) => makeGif(w, h, 1)],
    ['PNG', makePng],
    ['JPEG', makeJpeg],
    ['WebP', (w: number, h: number) => makeWebpVp8x(w, h, false)],
  ])('accepts %s at %i px per side and rejects one pixel more', async (_label, make) => {
    const edge = MAX_PIXELS_PER_SIDE;
    expect((await importOne({ body: make(edge, edge) }, 'edge')).kind).toBe('ok');
    expect(await importOne({ body: make(edge + 1, 10) }, 'wide')).toMatchObject({ kind: 'tooLarge', limit: 'dimensions' });
    expect(await importOne({ body: make(10, edge + 1) }, 'tall')).toMatchObject({ kind: 'tooLarge', limit: 'dimensions' });
  });

  it('accepts a GIF with exactly MAX_FRAMES_PER_FILE frames and rejects one more', async () => {
    const atLimit = await importOne({ body: makeGif(4, 4, MAX_FRAMES_PER_FILE) }, 'at');
    expect(atLimit.kind === 'ok' && atLimit.asset.frameCount).toBe(MAX_FRAMES_PER_FILE);
    expect(await importOne({ body: makeGif(4, 4, MAX_FRAMES_PER_FILE + 1) }, 'over')).toMatchObject({ kind: 'tooLarge', limit: 'frames' });
  });

  it('rejects zero-sized images', async () => {
    expect((await importOne({ body: makePng(0, 10) })).kind).toBe('unsupportedType');
  });
});

// ---------------------------------------------------------- concurrency and order

describe('importRemoteImages: concurrency and ordering', () => {
  it('runs at most two downloads at a time and returns results in input order', async () => {
    const net = deferredFetch();
    const candidates = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ url: url(name), name }));
    const progress: number[] = [];
    const run = importRemoteImages(candidates, {
      fetchBytes: net.fetchBytes,
      allowedHosts: ALLOWED,
      repository,
      onProgress: ({ index }) => progress.push(index),
    });

    await net.waitForPending(2);
    expect(net.pending.map((p) => p.url)).toEqual([url('a'), url('b')]);
    // Finish b before a; c starts in b's slot.
    net.pending[1].resolve({ body: makePng(2, 2) });
    await net.waitForPending(3);
    net.pending[0].resolve({ status: 500 });
    await net.waitForPending(4);
    net.pending[3].resolve({ body: makePng(4, 4) });
    net.pending[2].reject(new TypeError('offline'));
    await net.waitForPending(5);
    net.pending[4].resolve({ body: makePng(3, 3) });

    const results = await run;
    expect(net.maxInFlight).toBe(2);
    expect(results.map((r) => [r.candidate.name, r.kind])).toEqual([
      ['a', 'http'],
      ['b', 'ok'],
      ['c', 'network'],
      ['d', 'ok'],
      ['e', 'ok'],
    ]);
    expect([...progress].sort()).toEqual([0, 1, 2, 3, 4]);
    expect(progress[0]).toBe(1);
  });

  it('returns an empty list for no candidates', async () => {
    expect(await importRemoteImages([], { fetchBytes: fakeFetch({}), allowedHosts: ALLOWED, repository })).toEqual([]);
  });
});

// ---------------------------------------------------------- cancellation

describe('importRemoteImages: cancellation', () => {
  it('rolls back every newly stored asset and reports the batch as aborted', async () => {
    const preexisting = makePng(7, 7);
    const preexistingHash = await repository.put(new Blob([preexisting]), { mimeType: 'image/png', animated: false });

    const net = deferredFetch();
    const controller = new AbortController();
    const candidates: RemoteImageCandidate[] = ['a', 'b', 'c', 'd'].map((name) => ({ url: url(name) }));
    const okSeen: number[] = [];
    const run = importRemoteImages(candidates, {
      fetchBytes: net.fetchBytes,
      allowedHosts: ALLOWED,
      repository,
      signal: controller.signal,
      onProgress: ({ index, result }) => {
        if (result.kind === 'ok') okSeen.push(index);
      },
    });

    await net.waitForPending(2);
    net.pending[0].resolve({ body: makeGif(8, 8, 2) }); // new asset
    net.pending[1].resolve({ body: preexisting }); // already in the repository
    await net.waitForPending(4);
    await vi.waitFor(() => expect(okSeen).toEqual(expect.arrayContaining([0, 1])));
    expect((await repository.usage()).count).toBe(2);

    controller.abort();
    const results = await run;

    expect(results.map((r) => r.kind)).toEqual(['aborted', 'aborted', 'aborted', 'aborted']);
    // Only the asset this call created is removed; the pre-existing one stays.
    expect(await repository.usage()).toEqual({ count: 1, bytes: preexisting.byteLength });
    expect(await repository.has(preexistingHash)).toBe(true);
  });

  it('keeps definite failures in an aborted batch', async () => {
    const net = deferredFetch();
    const controller = new AbortController();
    const run = importRemoteImages([{ url: url('a') }, { url: url('b') }, { url: url('c') }], {
      fetchBytes: net.fetchBytes,
      allowedHosts: ALLOWED,
      repository,
      signal: controller.signal,
    });
    await net.waitForPending(2);
    net.pending[0].resolve({ status: 404 });
    await net.waitForPending(3);
    controller.abort();
    expect((await run).map((r) => r.kind)).toEqual(['http', 'aborted', 'aborted']);
  });

  it('does not fetch anything when the signal is already aborted', async () => {
    const fetchBytes = fakeFetch({});
    const controller = new AbortController();
    controller.abort();
    const results = await importRemoteImages([{ url: url('a') }, { url: url('b') }], {
      fetchBytes,
      allowedHosts: ALLOWED,
      repository,
      signal: controller.signal,
    });
    expect(results.map((r) => r.kind)).toEqual(['aborted', 'aborted']);
    expect(fetchBytes.calls).toEqual([]);
  });

  it('settles promptly even if fetchBytes ignores the abort signal', async () => {
    const controller = new AbortController();
    const fetchBytes: FetchBytes = () => new Promise<FetchedResponse>(() => undefined);
    const run = importRemoteImages([{ url: url('a') }], { fetchBytes, allowedHosts: ALLOWED, repository, signal: controller.signal });
    controller.abort();
    expect((await run).map((r) => r.kind)).toEqual(['aborted']);
  });

  it('rolls back and rethrows when storage fails', async () => {
    const failing: AssetRepository = {
      ...repository,
      put: vi.fn(async (blob, meta) => {
        if ((await blob.arrayBuffer()).byteLength > 200) throw new DOMException('Quota exceeded', 'QuotaExceededError');
        return repository.put(blob, meta);
      }),
    };
    const fetchBytes = fakeFetch({
      [url('small')]: { body: makePng(2, 2) },
      [url('big')]: { body: makeGif(10, 10, 20) },
      [url('later')]: { body: makePng(3, 3) },
    });
    await expect(
      importRemoteImages([{ url: url('small') }, { url: url('big') }, { url: url('later') }], {
        fetchBytes,
        allowedHosts: ALLOWED,
        repository: failing,
      }),
    ).rejects.toThrow(/Quota/);
    expect(await repository.usage()).toEqual({ count: 0, bytes: 0 });
  });
});

describe('cached imports', () => {
  it('validates cached bytes before storage without hitting the network', async () => {
    const fetchBytes = vi.fn<FetchBytes>();
    const results = await importRemoteImages([{ url: url('good') }, { url: url('bad') }], {
      fetchBytes, repository, allowedHosts: ALLOWED,
      readCached: async (item) => new Blob([item.url === url('good') ? makeGif(4, 4, 2).slice() : 'bad']),
    });
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(results[0]).toMatchObject({ kind: 'ok', asset: { animated: true, frameCount: 2 } });
    expect(results[1].kind).toBe('unsupportedType');
    expect((await repository.usage()).count).toBe(1);
  });

  it('releases disposable storage once and retries the same bytes on quota pressure', async () => {
    const put = vi.spyOn(repository, 'put').mockRejectedValueOnce(new DOMException('Full', 'QuotaExceededError'));
    const relieveQuota = vi.fn(async () => {});
    const readCached = vi.fn(async () => new Blob([makeGif(4, 4, 2).slice()]));
    const [result] = await importRemoteImages([{ url: url('good') }], {
      fetchBytes: vi.fn<FetchBytes>(), repository, allowedHosts: ALLOWED, readCached, relieveQuota,
    });
    expect(result.kind).toBe('ok');
    expect(relieveQuota).toHaveBeenCalledOnce();
    expect(readCached).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledTimes(2);
  });
});
