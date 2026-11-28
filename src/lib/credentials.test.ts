import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SECRET = 'arena_S3CRET_token_9f8e7d6c';
const KEY = 'slapchop.credentials.arena';

class MemoryStorage {
  data = new Map<string, string>();
  failWrites = false;
  getItem = vi.fn((key: string) => this.data.get(key) ?? null);
  setItem = vi.fn((key: string, value: string) => {
    // Mirrors engines whose errors can echo the offending value.
    if (this.failWrites) throw new DOMException(`QuotaExceededError writing ${value}`, 'QuotaExceededError');
    this.data.set(key, value);
  });
  removeItem = vi.fn((key: string) => {
    this.data.delete(key);
  });
}

let storage: MemoryStorage;

// The module keeps session tokens in memory, so each test gets a fresh copy;
// re-importing after resetModules also simulates an app reload.
async function loadModule() {
  vi.resetModules();
  return import('./credentials');
}

beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal('localStorage', storage);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('credentials', () => {
  it('keeps tokens in memory only by default', async () => {
    const credentials = await loadModule();
    credentials.setToken('arena', SECRET, { remember: false });
    expect(credentials.getToken('arena')).toBe(SECRET);
    expect(credentials.isTokenRemembered('arena')).toBe(false);
    expect(storage.data.size).toBe(0);

    const afterReload = await loadModule();
    expect(afterReload.getToken('arena')).toBeNull();
  });

  it('remembers tokens under a namespaced key and restores them after reload', async () => {
    const credentials = await loadModule();
    credentials.setToken('arena', `  ${SECRET}\n`, { remember: true });
    expect(storage.data.get(KEY)).toBe(SECRET);
    expect(credentials.isTokenRemembered('arena')).toBe(true);

    const afterReload = await loadModule();
    expect(afterReload.getToken('arena')).toBe(SECRET);
  });

  it('removes the remembered copy when remember is turned off', async () => {
    const credentials = await loadModule();
    credentials.setToken('arena', SECRET, { remember: true });
    credentials.setToken('arena', SECRET, { remember: false });
    expect(storage.data.has(KEY)).toBe(false);
    expect(credentials.getToken('arena')).toBe(SECRET);
  });

  it('forgetToken clears both memory and storage', async () => {
    const credentials = await loadModule();
    credentials.setToken('arena', SECRET, { remember: true });
    credentials.forgetToken('arena');
    expect(credentials.getToken('arena')).toBeNull();
    expect(credentials.isTokenRemembered('arena')).toBe(false);
    expect(storage.data.has(KEY)).toBe(false);
  });

  it('ignores a malformed remembered value', async () => {
    storage.data.set(KEY, 'has spaces in it');
    const credentials = await loadModule();
    expect(credentials.getToken('arena')).toBeNull();
    expect(credentials.isTokenRemembered('arena')).toBe(false);
  });

  it('works for session tokens when localStorage is unavailable', async () => {
    vi.stubGlobal('localStorage', undefined);
    const credentials = await loadModule();
    credentials.setToken('arena', SECRET, { remember: false });
    expect(credentials.getToken('arena')).toBe(SECRET);
    expect(() => credentials.setToken('arena', SECRET, { remember: true })).toThrow(credentials.CredentialError);
  });
});

describe('token redaction', () => {
  function collectStrings(error: unknown): string[] {
    expect(error).toBeInstanceOf(Error);
    const err = error instanceof Error ? error : new Error('not an error');
    return [err.message, String(err), err.stack ?? '', JSON.stringify(err), JSON.stringify(Object.entries(err))];
  }

  function captureThrow(fn: () => void): unknown {
    try {
      fn();
    } catch (error) {
      return error;
    }
    throw new Error('expected a throw');
  }

  it('never includes the token in errors or console output', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const credentials = await loadModule();
    const produced: string[] = [credentials.credentialStorageKey('arena')];

    // Malformed input: the rejected value must not be echoed back.
    produced.push(...collectStrings(captureThrow(() => credentials.setToken('arena', `${SECRET} ${SECRET}`, { remember: false }))));
    produced.push(...collectStrings(captureThrow(() => credentials.setToken('arena', `${SECRET}\u0000`, { remember: true }))));
    produced.push(...collectStrings(captureThrow(() => credentials.setToken('arena', SECRET.repeat(40), { remember: true }))));

    // Storage failure whose underlying exception contains the token.
    storage.failWrites = true;
    produced.push(...collectStrings(captureThrow(() => credentials.setToken('arena', SECRET, { remember: true }))));

    // Clearing failure.
    storage.removeItem.mockImplementationOnce(() => {
      throw new DOMException(`blocked while removing ${SECRET}`, 'SecurityError');
    });
    produced.push(...collectStrings(captureThrow(() => credentials.forgetToken('arena'))));

    for (const text of produced) expect(text).not.toContain(SECRET);
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) expect(JSON.stringify(call.map(String))).not.toContain(SECRET);
    }
  });
});
