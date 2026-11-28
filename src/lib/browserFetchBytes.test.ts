import { IDBFactory } from 'fake-indexeddb';
import { GifWriter } from 'omggif';
import { describe, expect, it } from 'vitest';
import { ARENA_ORIGINAL_HOSTS } from './arena';
import { importRemoteImages } from './assetImport';
import { createIdbAssetRepository } from './assetRepository';
import { createBrowserFetchBytes, readCappedBody, toFetchedResponse, type BrowserFetch } from './browserFetchBytes';
import { createLibraryDbOpener } from './libraryDb';

const ORIGINAL = 'https://d2w9rnfcy7mm78.cloudfront.net/aa11/original_aa11.gif';

/** A stream that hands out `chunks` one pull at a time and records how far it got. */
function trackedStream(chunks: Uint8Array[]) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[state.pulled]);
      state.pulled += 1;
    },
    cancel() {
      state.cancelled = true;
    },
  }, { highWaterMark: 0 });
  return { stream, state };
}

function withUrl(response: Response, url: string): Response {
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

function makeGif(frames: number): Uint8Array {
  const buffer = new Uint8Array(1024 + frames * 64);
  const writer = new GifWriter(buffer, 4, 4, { palette: [0x000000, 0xffffff], loop: 0 });
  for (let i = 0; i < frames; i += 1) writer.addFrame(0, 0, 1, 1, [i % 2], { delay: 5 });
  return buffer.slice(0, writer.end());
}

describe('createBrowserFetchBytes', () => {
  it('fetches with no Authorization header, no cookies, and no referrer', async () => {
    const calls: { input: string; init: RequestInit }[] = [];
    const fetchImpl: BrowserFetch = async (input, init) => {
      calls.push({ input, init });
      return new Response(new Uint8Array([1, 2, 3]));
    };
    const controller = new AbortController();
    await createBrowserFetchBytes(fetchImpl)(ORIGINAL, { signal: controller.signal });
    expect(calls).toHaveLength(1);
    const { input, init } = calls[0];
    expect(input).toBe(ORIGINAL);
    expect(init.headers).toBeUndefined();
    expect(JSON.stringify(init).toLowerCase()).not.toContain('authorization');
    expect(init.credentials).toBe('omit');
    expect(init.referrerPolicy).toBe('no-referrer');
    expect(init.mode).toBe('cors');
    expect(init.signal).toBe(controller.signal);
  });

  it('returns the final URL and passes headers through', async () => {
    const redirected = 'https://d2w9rnfcy7mm78.cloudfront.net/moved/original.gif';
    const fetchImpl: BrowserFetch = async () =>
      withUrl(new Response('x', { status: 202, headers: { 'Content-Type': 'text/html', 'X-Amzn-Waf-Action': 'challenge' } }), redirected);
    const response = await createBrowserFetchBytes(fetchImpl)(ORIGINAL, { signal: new AbortController().signal });
    expect(response.status).toBe(202);
    expect(response.url).toBe(redirected);
    expect(response.header('content-type')).toBe('text/html');
    expect(response.header('x-amzn-waf-action')).toBe('challenge');
    expect(response.header('content-length')).toBeNull();
  });

  it('falls back to the request URL only for synthetic responses with no URL', () => {
    expect(toFetchedResponse(new Response('x'), ORIGINAL).url).toBe(ORIGINAL);
  });

  it('propagates fetch rejections (network and abort) to the importer', async () => {
    const fetchImpl: BrowserFetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    await expect(createBrowserFetchBytes(fetchImpl)(ORIGINAL, { signal: new AbortController().signal })).rejects.toThrow('Failed to fetch');
  });
});

describe('readCappedBody', () => {
  it('concatenates a stream that fits under the cap', async () => {
    const { stream, state } = trackedStream([new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5])]);
    expect(Array.from((await readCappedBody(stream, 5)) ?? [])).toEqual([1, 2, 3, 4, 5]);
    expect(state.cancelled).toBe(false);
  });

  it('cancels the reader as soon as the body passes the cap', async () => {
    const chunk = () => new Uint8Array(4);
    const { stream, state } = trackedStream([chunk(), chunk(), chunk(), chunk(), chunk()]);
    expect(await readCappedBody(stream, 6)).toBeNull();
    expect(state.cancelled).toBe(true);
    // Two chunks put it over 6 bytes; nothing after that was pulled.
    expect(state.pulled).toBe(2);
  });

  it('returns an empty body when there is none', async () => {
    expect(await readCappedBody(null, 10)).toEqual(new Uint8Array(0));
  });

  it('reads through the FetchedResponse wrapper', async () => {
    const { stream, state } = trackedStream([new Uint8Array(8), new Uint8Array(8)]);
    const response = toFetchedResponse(new Response(stream), ORIGINAL);
    expect(await response.readBody(10)).toBeNull();
    expect(state.cancelled).toBe(true);
  });
});

describe('with importRemoteImages', () => {
  it('imports an animated GIF original through the adapter', async () => {
    const gif = makeGif(3);
    const fetchImpl: BrowserFetch = async (input) => withUrl(new Response(gif, { headers: { 'Content-Type': 'image/gif' } }), input);
    const repository = createIdbAssetRepository({ openDb: createLibraryDbOpener(() => new IDBFactory()) });
    const [result] = await importRemoteImages([{ url: ORIGINAL }], {
      fetchBytes: createBrowserFetchBytes(fetchImpl),
      allowedHosts: ARENA_ORIGINAL_HOSTS,
      repository,
    });
    expect(result.kind).toBe('ok');
    if (result.kind === 'ok') expect(result.asset).toMatchObject({ mimeType: 'image/gif', animated: true, frameCount: 3 });
  });
});
