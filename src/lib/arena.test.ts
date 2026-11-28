import { describe, expect, it } from 'vitest';
import channelContentsJson from './__fixtures__/arena/channel-contents.json?raw';
import channelJson from './__fixtures__/arena/channel.json?raw';
import error401Json from './__fixtures__/arena/error-401.json?raw';
import error403ForbiddenJson from './__fixtures__/arena/error-403-forbidden.json?raw';
import error403PremiumJson from './__fixtures__/arena/error-403-premium.json?raw';
import error404Json from './__fixtures__/arena/error-404.json?raw';
import error429Json from './__fixtures__/arena/error-429.json?raw';
import meJson from './__fixtures__/arena/me.json?raw';
import myChannelsJson from './__fixtures__/arena/my-channels.json?raw';
import {
  ARENA_API_BASE,
  ARENA_ORIGINAL_HOSTS,
  ArenaError,
  arenaCanSearch,
  arenaFolderItem,
  arenaImportCandidate,
  arenaItemName,
  arenaProvenance,
  createArenaClient,
  createLatestRequest,
  isArenaBlockImportable,
  normalizeArenaContentType,
  parseArenaChannel,
  parseArenaContentEntry,
  parseArenaMe,
  parseArenaPageMeta,
  parseChannelRef,
  type ArenaContentEntry,
  type ArenaFetch,
  type ArenaImageBlock,
} from './arena';
import { checkUrlAllowed } from './assetImport';

const TOKEN = 'tok_SECRET-value-123';
const NOW = 1_700_000_000_000;

// ---------------------------------------------------------- fake network

interface Reply {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
}

interface Call {
  url: URL;
  init: RequestInit;
}

function fakeFetch(handler: (url: URL, init: RequestInit) => Reply | Promise<Reply>): ArenaFetch & { calls: Call[] } {
  const calls: Call[] = [];
  const fn: ArenaFetch = async (input, init) => {
    const url = new URL(input);
    calls.push({ url, init });
    if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    const reply = await handler(url, init);
    if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    return new Response(reply.body ?? '', {
      status: reply.status ?? 200,
      headers: { 'content-type': 'application/json', ...reply.headers },
    });
  };
  return Object.assign(fn, { calls });
}

function client(handler: (url: URL, init: RequestInit) => Reply | Promise<Reply>, token: string | null = TOKEN) {
  const fetch = fakeFetch(handler);
  return { fetch, arena: createArenaClient({ fetch, getToken: () => token, now: () => NOW }) };
}

const replyWith = (body: string, status = 200, headers: Record<string, string> = {}) => () => ({ body, status, headers });

async function caught(promise: Promise<unknown>): Promise<ArenaError> {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (reason: unknown) => reason,
  );
  if (!(error instanceof ArenaError)) throw new Error(`expected ArenaError, got ${String(error)}`);
  return error;
}

const contents = (): ArenaContentEntry[] => JSON.parse(channelContentsJson).data.map(parseArenaContentEntry);
const entryFor = (id: number | string) => {
  const raw = JSON.parse(channelContentsJson).data.find((entry: { id: unknown }) => entry.id === id);
  return parseArenaContentEntry(raw);
};
const imageBlock = (entry: ArenaContentEntry): ArenaImageBlock => {
  if (entry.kind !== 'image') throw new Error(`expected image entry, got ${entry.kind}`);
  return entry.block;
};

// ------------------------------------------------------------- DTOs

describe('DTO validation', () => {
  it('parses /me into a minimal DTO without email or avatar', () => {
    const me = parseArenaMe(JSON.parse(meJson));
    expect(me).toEqual({ id: 1000001, slug: 'fixture-user', name: 'Fixture User', tier: 'free' });
  });

  it('rejects malformed /me payloads', () => {
    const base = JSON.parse(meJson);
    expect(parseArenaMe(null)).toBeNull();
    expect(parseArenaMe([])).toBeNull();
    expect(parseArenaMe({ ...base, id: '1000001' })).toBeNull();
    expect(parseArenaMe({ ...base, slug: '' })).toBeNull();
    expect(parseArenaMe({ ...base, tier: undefined })).toBeNull();
  });

  it('parses a channel and rejects missing counts or unknown visibility', () => {
    const raw = JSON.parse(channelJson);
    expect(parseArenaChannel(raw)).toEqual({
      id: 3000001,
      slug: 'fixture-textures',
      title: 'Fixture textures',
      visibility: 'public',
      counts: { blocks: 52, channels: 1, contents: 53 },
    });
    expect(parseArenaChannel({ ...raw, counts: undefined })).toBeNull();
    expect(parseArenaChannel({ ...raw, counts: { ...raw.counts, blocks: -1 } })).toBeNull();
    expect(parseArenaChannel({ ...raw, visibility: 'secret' })).toBeNull();
    expect(parseArenaChannel({ ...raw, type: 'Block' })).toBeNull();
  });

  it('parses an Image GIF block with full original metadata and attribution', () => {
    expect(imageBlock(entryFor(4000001))).toEqual({
      id: 4000001,
      title: 'Spinning loop',
      state: 'available',
      original: {
        url: 'https://d2w9rnfcy7mm78.cloudfront.net/aa11/original_aa11.gif',
        contentType: 'image/gif',
        filename: 'original_aa11.gif',
        width: 480,
        height: 270,
        bytes: 2_400_000,
      },
      thumbUrl: 'https://images.are.na/aa11/square.webp',
      previewUrl: 'https://images.are.na/aa11/medium.webp',
      sourceUrl: 'https://example.com/spinning-loop',
    });
  });

  it('keeps a null title and null source', () => {
    const block = imageBlock(entryFor(4000002));
    expect(block.title).toBeNull();
    expect(block.sourceUrl).toBeNull();
    expect(block.original.contentType).toBe('image/png');
  });

  it('treats an Embed with a GIF image and null dimensions as importable', () => {
    const block = imageBlock(entryFor(4000003));
    expect(block.original).toMatchObject({ contentType: 'image/gif', width: null, height: null, bytes: null });
    expect(block.original.url).toBe('https://d2w9rnfcy7mm78.cloudfront.net/cc33/original_cc33.gif');
    expect(block.sourceUrl).toBe('https://giphy.com/gifs/fixture');
    expect(isArenaBlockImportable(block)).toBe(true);
  });

  it('takes an Attachment original from the attachment, not its preview image', () => {
    const block = imageBlock(entryFor(4000005));
    expect(block.original).toEqual({
      url: 'https://d2w9rnfcy7mm78.cloudfront.net/ee55/loop.gif',
      contentType: 'image/gif',
      filename: 'loop.gif',
      width: null,
      height: null,
      bytes: 3_000_000,
    });
  });

  it('returns nested channels as navigable entries', () => {
    expect(entryFor(3000002)).toEqual({
      kind: 'channel',
      channel: { id: 3000002, slug: 'nested-loops', title: 'Nested loops', visibility: 'public', counts: { blocks: 200, channels: 0, contents: 200 } },
    });
  });

  it('returns every other entry as unsupported with a reason instead of dropping it', () => {
    const entries = contents();
    expect(entries).toHaveLength(14);
    const summary = entries.map((entry) =>
      entry.kind === 'unsupported' ? `${entry.blockType}:${entry.reason}` : entry.kind === 'image' ? `image:${entry.block.id}` : `channel:${entry.channel.slug}`,
    );
    expect(summary).toEqual([
      'image:4000001',
      'image:4000002',
      'image:4000003',
      // A video embed's stored image is a still JPEG thumbnail, which the rule admits.
      'image:4000004',
      'image:4000005',
      'Attachment:unsupportedFormat',
      'Text:unsupportedType',
      'Link:unsupportedType',
      'channel:nested-loops',
      'PendingBlock:unsupportedType',
      'Image:notReady',
      'Embed:unsupportedFormat',
      'Image:unsupportedFormat',
      'Image:malformed',
    ]);
  });

  it('keeps thumbnails and titles on unsupported entries for display', () => {
    const link = entryFor(4000008);
    expect(link).toMatchObject({ kind: 'unsupported', id: 4000008, title: 'A link', thumbUrl: 'https://images.are.na/gg77/square.webp' });
    expect(entryFor('not-a-number')).toMatchObject({ kind: 'unsupported', id: null, title: null, reason: 'malformed' });
  });

  it('rejects malformed block fields', () => {
    const raw = JSON.parse(channelContentsJson).data[0];
    const variant = (patch: Record<string, unknown>, imagePatch: Record<string, unknown> = {}) =>
      parseArenaContentEntry({ ...raw, ...patch, image: { ...raw.image, ...imagePatch } });
    expect(parseArenaContentEntry(null)).toMatchObject({ kind: 'unsupported', reason: 'malformed', blockType: 'unknown' });
    expect(parseArenaContentEntry('Image')).toMatchObject({ reason: 'malformed' });
    expect(variant({ state: 'weird' })).toMatchObject({ reason: 'malformed' });
    expect(variant({ title: 42 })).toMatchObject({ reason: 'malformed' });
    expect(variant({}, { width: '480' })).toMatchObject({ reason: 'malformed' });
    expect(variant({}, { file_size: -5 })).toMatchObject({ reason: 'malformed' });
    expect(variant({}, { src: 'javascript:alert(1)' })).toMatchObject({ reason: 'malformed' });
    expect(variant({}, { src: 'http://d2w9rnfcy7mm78.cloudfront.net/a.gif' })).toMatchObject({ reason: 'malformed' });
    expect(parseArenaContentEntry({ ...raw, image: undefined })).toMatchObject({ reason: 'malformed' });
    expect(parseArenaContentEntry({ ...raw, type: 'Attachment', attachment: undefined })).toMatchObject({ reason: 'malformed' });
  });

  it('drops thumbnail URLs that are not HTTPS rather than passing them to <img>', () => {
    const raw = JSON.parse(channelContentsJson).data[0];
    const entry = parseArenaContentEntry({ ...raw, image: { ...raw.image, square: { src: 'data:image/png;base64,AAAA' } } });
    expect(imageBlock(entry).thumbUrl).toBeNull();
  });

  it('normalizes declared content types', () => {
    expect(normalizeArenaContentType('IMAGE/GIF')).toBe('image/gif');
    expect(normalizeArenaContentType('image/jpg')).toBe('image/jpeg');
    expect(normalizeArenaContentType('image/webp; charset=binary')).toBe('image/webp');
    expect(normalizeArenaContentType('image/svg+xml')).toBeNull();
    expect(normalizeArenaContentType(null)).toBeNull();
  });
});

// ------------------------------------------------------------ pagination

describe('pagination meta', () => {
  it('maps the documented meta fields', () => {
    expect(parseArenaPageMeta(JSON.parse(channelContentsJson).meta)).toEqual({
      currentPage: 2,
      totalPages: 4,
      totalCount: 53,
      hasMore: true,
      nextPage: 3,
    });
  });

  it('reports no next page on the last page even if next_page is present', () => {
    expect(parseArenaPageMeta({ current_page: 4, total_pages: 4, total_count: 53, has_more_pages: false, next_page: null })).toMatchObject({
      hasMore: false,
      nextPage: null,
    });
    expect(parseArenaPageMeta({ current_page: 4, total_pages: 4, has_more_pages: false, next_page: 5 })).toMatchObject({ nextPage: null });
  });

  it('derives the next page when next_page is omitted', () => {
    expect(parseArenaPageMeta({ current_page: 1, total_pages: 2, has_more_pages: true })).toEqual({
      currentPage: 1,
      totalPages: 2,
      totalCount: null,
      hasMore: true,
      nextPage: 2,
    });
  });

  it('rejects malformed meta', () => {
    expect(parseArenaPageMeta(undefined)).toBeNull();
    expect(parseArenaPageMeta({ current_page: 0, total_pages: 1, has_more_pages: false })).toBeNull();
    expect(parseArenaPageMeta({ current_page: 1, total_pages: 1, has_more_pages: 'no' })).toBeNull();
    expect(parseArenaPageMeta({ current_page: 1, total_pages: 1, has_more_pages: true, next_page: 'two' })).toBeNull();
  });
});

// -------------------------------------------------------------- requests

describe('client requests', () => {
  it('sends the bearer token to the API only, with no cookies or referrer', async () => {
    const { fetch, arena } = client(replyWith(meJson));
    await arena.getMe();
    const [call] = fetch.calls;
    expect(call.url.toString()).toBe(`${ARENA_API_BASE}/me`);
    expect(call.init.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' });
    expect(call.init.credentials).toBe('omit');
    expect(call.init.referrerPolicy).toBe('no-referrer');
  });

  it('reads the token per request, so a token change takes effect immediately', async () => {
    let token = 'first';
    const fetch = fakeFetch(replyWith(meJson));
    const arena = createArenaClient({ fetch, getToken: () => token });
    await arena.getMe();
    token = 'second';
    await arena.getMe();
    expect(fetch.calls.map((call) => (call.init.headers as Record<string, string>).Authorization)).toEqual(['Bearer first', 'Bearer second']);
  });

  it("lists the user's channels, skipping invalid entries", async () => {
    const { fetch, arena } = client(replyWith(myChannelsJson, 200, { 'x-ratelimit-remaining': '117', 'x-ratelimit-reset': '1700000060' }));
    const page = await arena.listMyChannels({ id: 1000001 });
    const { url } = fetch.calls[0];
    expect(url.pathname).toBe('/v3/users/1000001/contents');
    expect(Object.fromEntries(url.searchParams)).toEqual({ type: 'Channel', per: '48', page: '1', sort: 'updated_at_desc' });
    expect(page.items.map((channel) => [channel.slug, channel.visibility])).toEqual([
      ['fixture-gif-shelf', 'closed'],
      ['private-channel-a1b2c3', 'private'],
    ]);
    expect(page.skipped).toBe(1);
    expect(page.meta).toEqual({ currentPage: 1, totalPages: 2, totalCount: 5, hasMore: true, nextPage: 2 });
    expect(page.rateLimit).toEqual({ remaining: 117, resetAt: 1_700_000_060_000 });
  });

  it('gets a channel by slug, encoding the path segment', async () => {
    const { fetch, arena } = client(replyWith(channelJson));
    const channel = await arena.getChannel('fixture-textures');
    expect(channel.slug).toBe('fixture-textures');
    expect(fetch.calls[0].url.pathname).toBe('/v3/channels/fixture-textures');
    await arena.getChannel('a/../b').catch(() => undefined);
    expect(fetch.calls[1].url.pathname).toBe('/v3/channels/a%2F..%2Fb');
  });

  it('lists one page of channel contents with page, per, and sort', async () => {
    const { fetch, arena } = client(replyWith(channelContentsJson));
    const page = await arena.listChannelContents('fixture-textures', 2, 14, { sort: 'position_asc' });
    expect(Object.fromEntries(fetch.calls[0].url.searchParams)).toEqual({ per: '14', page: '2', sort: 'position_asc' });
    expect(page.items).toHaveLength(14);
    expect(page.meta.nextPage).toBe(3);
    expect(page.rateLimit).toEqual({ remaining: null, resetAt: null });
    expect(fetch.calls).toHaveLength(1);
  });

  it('defaults to 48 per page and caps per at 100', async () => {
    const { fetch, arena } = client(replyWith(channelContentsJson));
    await arena.listChannelContents('x');
    await arena.listChannelContents('x', 1, 500);
    expect(fetch.calls.map((call) => call.url.searchParams.get('per'))).toEqual(['48', '100']);
  });

  it('rejects invalid page arguments before any request', async () => {
    const { fetch, arena } = client(replyWith(channelContentsJson));
    await expect(arena.listChannelContents('x', 0)).rejects.toBeInstanceOf(RangeError);
    await expect(arena.listChannelContents('x', 1, 0)).rejects.toBeInstanceOf(RangeError);
    await expect(arena.listChannelContents('x', 1.5)).rejects.toBeInstanceOf(RangeError);
    await expect(arena.getChannel('  ')).rejects.toBeInstanceOf(RangeError);
    expect(fetch.calls).toHaveLength(0);
  });

  it('fails with missingToken without making a request', async () => {
    const { fetch, arena } = client(replyWith(meJson), null);
    expect((await caught(arena.getMe())).kind).toBe('missingToken');
    expect(fetch.calls).toHaveLength(0);
  });
});

// -------------------------------------------------------------- malformed

describe('malformed responses', () => {
  it('maps invalid JSON to malformed', async () => {
    const { arena } = client(replyWith('<!doctype html><p>oops'));
    expect((await caught(arena.getMe())).kind).toBe('malformed');
  });

  it('maps an empty body to malformed', async () => {
    const { arena } = client(replyWith(''));
    expect((await caught(arena.getMe())).kind).toBe('malformed');
  });

  it('maps a wrong top-level shape to malformed', async () => {
    const cases = [
      JSON.stringify({ data: {}, meta: JSON.parse(channelContentsJson).meta }),
      JSON.stringify({ data: [] }),
      JSON.stringify([]),
    ];
    for (const body of cases) {
      const { arena } = client(replyWith(body));
      expect((await caught(arena.listChannelContents('x'))).kind).toBe('malformed');
    }
    const { arena } = client(replyWith(JSON.stringify({ id: 'nope' })));
    expect((await caught(arena.getChannel('x'))).kind).toBe('malformed');
  });
});

// ----------------------------------------------------------------- errors

describe('error mapping', () => {
  it('maps 401 to unauthorized', async () => {
    const { arena } = client(replyWith(error401Json, 401));
    const error = await caught(arena.getMe());
    expect(error).toMatchObject({ kind: 'unauthorized', status: 401 });
  });

  it('maps a 403 Premium message to premiumRequired', async () => {
    const { arena } = client(replyWith(error403PremiumJson, 403));
    expect(await caught(arena.listChannelContents('x'))).toMatchObject({ kind: 'premiumRequired', status: 403 });
  });

  it('maps any other 403 to forbidden and includes the API message', async () => {
    const { arena } = client(replyWith(error403ForbiddenJson, 403));
    const error = await caught(arena.getChannel('private-thing'));
    expect(error).toMatchObject({ kind: 'forbidden', status: 403 });
    expect(error.message).toContain('You do not have permission');
  });

  it('maps a 403 without a body to forbidden', async () => {
    const { arena } = client(replyWith('', 403));
    expect((await caught(arena.getMe())).kind).toBe('forbidden');
  });

  it('maps 429 with Retry-After seconds', async () => {
    const { arena } = client(replyWith(error429Json, 429, { 'retry-after': '37', 'x-ratelimit-reset': '1700000100' }));
    const error = await caught(arena.getMe());
    expect(error).toMatchObject({ kind: 'rateLimited', status: 429, retryAfterMs: 37_000, resetAt: 1_700_000_100_000 });
    expect(error.message).toContain('37 seconds');
  });

  it('maps 429 with only X-RateLimit-Reset', async () => {
    const { arena } = client(replyWith(error429Json, 429, { 'x-ratelimit-reset': '1700000012' }));
    expect(await caught(arena.getMe())).toMatchObject({ kind: 'rateLimited', retryAfterMs: 12_000, resetAt: 1_700_000_012_000 });
  });

  it('maps 429 with an HTTP-date Retry-After', async () => {
    const at = new Date(NOW + 5_000).toUTCString();
    const { arena } = client(replyWith('', 429, { 'retry-after': at }));
    expect(await caught(arena.getMe())).toMatchObject({ kind: 'rateLimited', retryAfterMs: 5_000, resetAt: NOW + 5_000 });
  });

  it('falls back to the body retry_after when no header is exposed', async () => {
    const { arena } = client(replyWith(error429Json, 429));
    expect(await caught(arena.getMe())).toMatchObject({ kind: 'rateLimited', retryAfterMs: 42_000, resetAt: NOW + 42_000 });
  });

  it('maps 429 with no timing information', async () => {
    const { arena } = client(replyWith('', 429));
    const error = await caught(arena.getMe());
    expect(error).toMatchObject({ kind: 'rateLimited', retryAfterMs: null, resetAt: null });
  });

  it('maps 404 to notFound', async () => {
    const { arena } = client(replyWith(error404Json, 404));
    expect(await caught(arena.getChannel('nope'))).toMatchObject({ kind: 'notFound', status: 404 });
  });

  it('maps other statuses to http', async () => {
    const { arena } = client(replyWith('{"error":"Internal Server Error","code":500}', 500));
    const error = await caught(arena.getMe());
    expect(error).toMatchObject({ kind: 'http', status: 500 });
    expect(error.message).toContain('HTTP 500');
  });

  it('maps a transport failure to network', async () => {
    const { arena } = client(() => {
      throw new TypeError('Failed to fetch');
    });
    const error = await caught(arena.getMe());
    expect(error.kind).toBe('network');
    expect(error.message).toContain('Failed to fetch');
  });

  it('maps a pre-aborted signal to aborted without a request', async () => {
    const { fetch, arena } = client(replyWith(meJson));
    const controller = new AbortController();
    controller.abort();
    expect((await caught(arena.getMe({ signal: controller.signal }))).kind).toBe('aborted');
    expect(fetch.calls).toHaveLength(0);
  });

  it('maps an abort during the request to aborted', async () => {
    const controller = new AbortController();
    const { arena } = client(async () => {
      controller.abort();
      return { body: meJson };
    });
    expect((await caught(arena.getMe({ signal: controller.signal }))).kind).toBe('aborted');
  });

  it('passes the signal to fetch', async () => {
    const { fetch, arena } = client(replyWith(meJson));
    const controller = new AbortController();
    await arena.getMe({ signal: controller.signal });
    expect(fetch.calls[0].init.signal).toBe(controller.signal);
  });
});

// -------------------------------------------------------- token redaction

describe('token redaction', () => {
  const leaks = (error: ArenaError) => [error.message, String(error), JSON.stringify(error), error.stack ?? ''].some((text) => text.includes(TOKEN));

  it('never puts the token in a network error, even if the transport echoes it', async () => {
    const { arena } = client(() => {
      throw new Error(`connect failed: Authorization: Bearer ${TOKEN}`);
    });
    const error = await caught(arena.getMe());
    expect(error.kind).toBe('network');
    expect(leaks(error)).toBe(false);
    expect(error.message).toContain('[redacted]');
    expect('cause' in error && error.cause !== undefined).toBe(false);
  });

  it('never puts the token in an HTTP error, even if the server echoes it', async () => {
    const body = JSON.stringify({ error: 'Forbidden', code: 403, details: { message: `token ${TOKEN} lacks scope` } });
    const { arena } = client(replyWith(body, 403));
    const error = await caught(arena.getMe());
    expect(error.kind).toBe('forbidden');
    expect(leaks(error)).toBe(false);
  });

  it('keeps the token out of every error kind and every DTO', async () => {
    const replies: Reply[] = [
      { status: 401, body: error401Json },
      { status: 404, body: error404Json },
      { status: 429, body: error429Json },
      { status: 500, body: `{"error":"${TOKEN}"}` },
      { status: 200, body: 'not json' },
    ];
    for (const reply of replies) {
      const { arena } = client(() => reply);
      expect(leaks(await caught(arena.getMe()))).toBe(false);
    }
    const ok = client((url) => ({ body: url.pathname.endsWith('/contents') ? channelContentsJson : meJson }));
    const dtos = [await ok.arena.getMe(), await ok.arena.listChannelContents('x')];
    expect(JSON.stringify(dtos)).not.toContain(TOKEN);
  });
});

// ------------------------------------------------------------------ search

describe('searchImages', () => {
  it('is gated on tier without spending a request', async () => {
    const { fetch, arena } = client(replyWith(channelContentsJson));
    expect(arenaCanSearch({ tier: 'free' })).toBe(false);
    expect(arenaCanSearch({ tier: 'guest' })).toBe(false);
    expect(arenaCanSearch({ tier: 'premium' })).toBe(true);
    expect(arenaCanSearch({ tier: 'supporter' })).toBe(true);
    expect((await caught(arena.searchImages({ tier: 'free' }, 'loops'))).kind).toBe('premiumRequired');
    expect(fetch.calls).toHaveLength(0);
  });

  it('searches image-bearing block types for a premium account', async () => {
    const { fetch, arena } = client(replyWith(channelContentsJson));
    const page = await arena.searchImages({ tier: 'premium' }, '  loops ', 2, { per: 24 });
    expect(fetch.calls[0].url.pathname).toBe('/v3/search');
    expect(Object.fromEntries(fetch.calls[0].url.searchParams)).toEqual({ query: 'loops', type: 'Image,Embed,Attachment', per: '24', page: '2' });
    expect(page.items[0].kind).toBe('image');
  });

  it('still maps a server-side Premium 403', async () => {
    const { arena } = client(replyWith(error403PremiumJson, 403));
    expect((await caught(arena.searchImages({ tier: 'premium' }, 'x'))).kind).toBe('premiumRequired');
  });
});

// -------------------------------------------------------------- channel ref

describe('parseChannelRef', () => {
  it.each([
    ['https://www.are.na/some-user/textural-gifs', 'textural-gifs'],
    ['http://are.na/some-user/textural-gifs', 'textural-gifs'],
    ['are.na/some-user/textural-gifs', 'textural-gifs'],
    ['www.are.na/some-user/textural-gifs', 'textural-gifs'],
    ['WWW.ARE.NA/Some-User/gifs-2lcwrl3fh9c', 'gifs-2lcwrl3fh9c'],
    ['https://www.are.na/some-user/textural-gifs/', 'textural-gifs'],
    ['https://www.are.na/some-user/textural-gifs?sort=desc&page=2', 'textural-gifs'],
    ['https://www.are.na/some-user/textural-gifs#top', 'textural-gifs'],
    ['are.na/some-user/textural-gifs/?utm_source=x', 'textural-gifs'],
    ['  textural-gifs  ', 'textural-gifs'],
    ['gifs_pasrpoqcr88', 'gifs_pasrpoqcr88'],
    ['123456', '123456'],
  ])('accepts %s', (input, expected) => {
    expect(parseChannelRef(input)).toBe(expected);
  });

  it.each([
    [''],
    ['   '],
    ['two words'],
    ['-leading-hyphen'],
    ['are.na'],
    ['https://www.are.na'],
    ['https://www.are.na/some-user'],
    ['https://www.are.na/some-user/channel/extra'],
    ['https://www.are.na/block/12345'],
    ['https://www.are.na/settings/personal-access-tokens'],
    ['https://example.com/some-user/textural-gifs'],
    ['https://are.na.evil.test/some-user/textural-gifs'],
    ['https://user:pass@www.are.na/some-user/textural-gifs'],
    ['https://www.are.na:8443/some-user/textural-gifs'],
    ['ftp://are.na/some-user/textural-gifs'],
    ['javascript:alert(1)'],
    ['https://www.are.na/some-user/%2e%2e'],
    ['https://www.are.na/some-user/slug.with.dots'],
    ['../../etc/passwd'],
  ])('rejects %s', (input) => {
    expect(parseChannelRef(input)).toBeNull();
  });
});

// ----------------------------------------------------------- stale pages

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createLatestRequest', () => {
  it('discards a page that resolves after a newer request started', async () => {
    const lane = createLatestRequest();
    const first = deferred<string>();
    const second = deferred<string>();
    const a = lane.run(() => first.promise);
    const b = lane.run(() => second.promise);
    second.resolve('page from B');
    first.resolve('page from A');
    expect(await b).toEqual({ stale: false, value: 'page from B' });
    expect(await a).toEqual({ stale: true });
  });

  it('aborts the superseded request and swallows its rejection as stale', async () => {
    const lane = createLatestRequest();
    let firstSignal: AbortSignal | null = null;
    const a = lane.run(
      (signal) =>
        new Promise<string>((_, reject) => {
          firstSignal = signal;
          signal.addEventListener('abort', () => reject(new ArenaError('aborted', 'cancelled')));
        }),
    );
    const b = lane.run(async () => 'fresh');
    expect(firstSignal).not.toBeNull();
    expect(firstSignal?.aborted).toBe(true);
    expect(await a).toEqual({ stale: true });
    expect(await b).toEqual({ stale: false, value: 'fresh' });
  });

  it('rethrows errors from the current request', async () => {
    const lane = createLatestRequest();
    await expect(lane.run(async () => Promise.reject(new ArenaError('notFound', 'gone')))).rejects.toMatchObject({ kind: 'notFound' });
  });

  it('marks an in-flight request stale on cancel', async () => {
    const lane = createLatestRequest();
    const pending = deferred<string>();
    let signal: AbortSignal | null = null;
    const run = lane.run((s) => {
      signal = s;
      return pending.promise;
    });
    lane.cancel();
    pending.resolve('late');
    expect(await run).toEqual({ stale: true });
    expect(signal?.aborted).toBe(true);
  });

  it('drops a stale channel page from the real client when the user navigates away', async () => {
    const gates = new Map<string, ReturnType<typeof deferred<void>>>();
    const { arena } = client(async (url) => {
      const gate = deferred<void>();
      gates.set(url.pathname, gate);
      await gate.promise;
      return { body: channelContentsJson };
    });
    const lane = createLatestRequest();
    const first = lane.run((signal) => arena.listChannelContents('channel-a', 1, 48, { signal }));
    await Promise.resolve();
    const second = lane.run((signal) => arena.listChannelContents('channel-b', 1, 48, { signal }));
    await Promise.resolve();
    gates.get('/v3/channels/channel-b/contents')?.resolve();
    gates.get('/v3/channels/channel-a/contents')?.resolve();
    expect(await first).toEqual({ stale: true });
    const fresh = await second;
    expect(fresh.stale).toBe(false);
  });
});

// ----------------------------------------------------------- import glue

describe('import mapping', () => {
  const gif = imageBlock(entryFor(4000001));
  const untitled = imageBlock(entryFor(4000002));
  const embed = imageBlock(entryFor(4000003));

  it('builds an importRemoteImages candidate pointing at the original', () => {
    const candidate = arenaImportCandidate(gif, 'fixture-textures');
    expect(candidate).toEqual({ url: gif.original.url, block: gif, channelSlug: 'fixture-textures' });
    expect(checkUrlAllowed(candidate.url, ARENA_ORIGINAL_HOSTS)).toBeNull();
  });

  // Only the images.are.na resize host is excluded by hostname. Live data shows
  // some channels serve `square.src` from the originals CloudFront host too, so
  // the allowlist alone can't tell a thumbnail from an original: importing is
  // correct because candidates are always built from `original.url`.
  it('rejects images.are.na resize-service URLs', () => {
    expect(gif.thumbUrl).toBe('https://images.are.na/aa11/square.webp');
    expect(checkUrlAllowed(gif.thumbUrl ?? '', ARENA_ORIGINAL_HOSTS)).toMatch(/not on the allowlist/);
  });

  it('builds candidates from the original even when the thumbnail shares its host', () => {
    const sameHostThumb = { ...gif, thumbUrl: 'https://d2w9rnfcy7mm78.cloudfront.net/aa11/square_aa11.gif' };
    expect(arenaImportCandidate(sameHostThumb, 'x').url).toBe(gif.original.url);
  });

  it('maps provenance with a string block id and nullable source URL', () => {
    expect(arenaProvenance(embed, 'fixture-textures')).toEqual({
      provider: 'arena',
      blockId: '4000003',
      channelSlug: 'fixture-textures',
      title: 'Giphy embed',
      sourceUrl: 'https://giphy.com/gifs/fixture',
    });
    expect(arenaProvenance(untitled, 'x')).toMatchObject({ blockId: '4000002', title: '', sourceUrl: null });
  });

  it('names items from the title, then the filename, then the block id', () => {
    expect(arenaItemName(gif)).toBe('Spinning loop');
    expect(arenaItemName(untitled)).toBe('original_bb22.png');
    expect(arenaItemName({ ...untitled, title: '   ', original: { ...untitled.original, filename: null } })).toBe('arena-4000002');
    const hash = 'a'.repeat(64);
    expect(arenaFolderItem(gif, 'fixture-textures', hash)).toEqual({
      contentHash: hash,
      name: 'Spinning loop',
      provenance: arenaProvenance(gif, 'fixture-textures'),
    });
  });

  it('only treats available blocks as importable', () => {
    expect(isArenaBlockImportable({ ...gif, state: 'processing' })).toBe(false);
    expect(isArenaBlockImportable({ ...gif, state: 'failed' })).toBe(false);
  });
});
