import { describe, expect, it } from 'vitest';
import { ArenaError, type ArenaErrorKind } from './arena';
import { CredentialError } from './credentials';
import { arenaErrorCopy, formatBytes, importResultCopy, libraryErrorCopy, pluralize } from './libraryCopy';

const TOKEN = 'sekrit-token-value-123';
const candidate = { url: 'https://d2w9rnfcy7mm78.cloudfront.net/1/original.gif' };

describe('arenaErrorCopy', () => {
  const kinds: ArenaErrorKind[] = ['missingToken', 'unauthorized', 'premiumRequired', 'forbidden', 'rateLimited', 'notFound', 'http', 'network', 'malformed'];

  it.each(kinds)('maps %s to copy in both contexts', (kind) => {
    const error = new ArenaError(kind, `server said ${TOKEN}`, { status: 500 });
    for (const context of ['connect', 'browse'] as const) {
      const copy = arenaErrorCopy(error, context);
      expect(copy).not.toBeNull();
      expect(copy?.title.length).toBeGreaterThan(0);
      // Never passes the error's message (which could carry server text) through.
      expect(JSON.stringify(copy)).not.toContain(TOKEN);
    }
  });

  it('stays silent for aborted requests', () => {
    expect(arenaErrorCopy(new ArenaError('aborted', 'x'), 'browse')).toBeNull();
  });

  it('includes the Retry-After wait for rate limits', () => {
    const copy = arenaErrorCopy(new ArenaError('rateLimited', 'x', { status: 429, retryAfterMs: 4200 }), 'browse');
    expect(copy?.detail).toContain('5 seconds');
  });

  it('words unauthorized differently while connecting and browsing', () => {
    const error = new ArenaError('unauthorized', 'x', { status: 401 });
    expect(arenaErrorCopy(error, 'connect')?.title).toBe('Token rejected');
    expect(arenaErrorCopy(error, 'browse')?.detail).toContain('Reconnect');
  });
});

describe('libraryErrorCopy', () => {
  it('passes CredentialError messages, which name the provider only', () => {
    const copy = libraryErrorCopy(new CredentialError('arena', 'Can’t remember the Are.na token: site storage is full or blocked.'), 'connect');
    expect(copy?.detail).toContain('site storage');
  });

  it('hides the message of unknown errors', () => {
    const copy = libraryErrorCopy(new Error(`boom ${TOKEN}`), 'connect');
    expect(JSON.stringify(copy)).not.toContain(TOKEN);
  });
});

describe('importResultCopy', () => {
  it('returns null for ok results', () => {
    expect(importResultCopy({
      kind: 'ok',
      candidate,
      asset: { contentHash: 'a'.repeat(64), mimeType: 'image/gif', byteSize: 1, width: 1, height: 1, animated: true, frameCount: 2 },
    })).toBeNull();
  });

  it('never offers Retry for WAF blocks', () => {
    expect(importResultCopy({ kind: 'blocked', candidate, detail: 'waf' })).toMatchObject({ retryable: false });
  });

  it('offers Retry for transient failures only', () => {
    expect(importResultCopy({ kind: 'network', candidate, detail: 'x' })?.retryable).toBe(true);
    expect(importResultCopy({ kind: 'http', candidate, status: 503 })?.retryable).toBe(true);
    expect(importResultCopy({ kind: 'http', candidate, status: 429 })?.retryable).toBe(true);
    expect(importResultCopy({ kind: 'http', candidate, status: 404 })?.retryable).toBe(false);
    expect(importResultCopy({ kind: 'tooLarge', candidate, limit: 'bytes', detail: 'big' })?.retryable).toBe(false);
    expect(importResultCopy({ kind: 'unsupportedType', candidate, detail: 'nope' })?.retryable).toBe(false);
    expect(importResultCopy({ kind: 'disallowedUrl', candidate, detail: 'host' })?.retryable).toBe(false);
  });
});

describe('formatting', () => {
  it('formats byte sizes in binary units', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(11 * 1024 * 1024)).toBe('11 MB');
  });

  it('pluralizes counts', () => {
    expect(pluralize(1, 'block')).toBe('1 block');
    expect(pluralize(1200, 'block')).toBe('1,200 blocks');
  });
});
