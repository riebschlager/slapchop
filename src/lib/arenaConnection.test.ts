import { describe, expect, it, vi } from 'vitest';
import { ArenaError, type ArenaClient, type ArenaMe } from './arena';
import { createArenaConnectionStore, type ArenaConnectionDeps } from './arenaConnection';

const ME: ArenaMe = { id: 1, slug: 'someone', name: 'Someone', tier: 'free' };

function setup(getMe: (token: string | null) => Promise<ArenaMe>, stored: string | null = null) {
  let token = stored;
  const credentials: ArenaConnectionDeps['credentials'] = {
    getToken: vi.fn(() => token),
    setToken: vi.fn((_provider, value: string) => {
      token = value;
    }),
    forgetToken: vi.fn(() => {
      token = null;
    }),
    isTokenRemembered: vi.fn(() => false),
  };
  const unused = () => Promise.reject(new Error('not used by the connection store'));
  const createClient = (readToken: () => string | null): ArenaClient => ({
    getMe: () => getMe(readToken()),
    listMyChannels: unused,
    getChannel: unused,
    listChannelContents: unused,
    searchImages: unused,
  });
  const store = createArenaConnectionStore({ createClient, credentials });
  return { store, credentials, current: () => token };
}

describe('arena connection store', () => {
  it('validates the candidate before storing it', async () => {
    const getMe = vi.fn(async (token: string | null) => {
      expect(token).toBe('good-token');
      return ME;
    });
    const { store, credentials } = setup(getMe);
    await expect(store.getState().connect('  good-token\n', true)).resolves.toBe(true);
    expect(credentials.setToken).toHaveBeenCalledWith('arena', 'good-token', { remember: true });
    expect(store.getState()).toMatchObject({ status: 'connected', me: ME, remember: true });
  });

  it('does not store a token Are.na rejects', async () => {
    const { store, credentials } = setup(async () => {
      throw new ArenaError('unauthorized', 'nope', { status: 401 });
    });
    await expect(store.getState().connect('bad-token', false)).resolves.toBe(false);
    expect(credentials.setToken).not.toHaveBeenCalled();
    expect(store.getState().status).toBe('error');
    expect(store.getState().error?.title).toBe('Token rejected');
  });

  it('rejects malformed tokens without a request', async () => {
    const getMe = vi.fn(async () => ME);
    const { store } = setup(getMe);
    await store.getState().connect('has space', false);
    expect(getMe).not.toHaveBeenCalled();
    expect(store.getState().error?.title).toBe('Token not valid');
  });

  it('keeps the previous connection when a replacement token fails', async () => {
    let calls = 0;
    const { store } = setup(async () => {
      calls += 1;
      if (calls === 1) return ME;
      throw new ArenaError('unauthorized', 'nope', { status: 401 });
    });
    await store.getState().connect('first', false);
    await store.getState().connect('second', false);
    expect(store.getState()).toMatchObject({ status: 'connected', me: ME });
    expect(store.getState().error).not.toBeNull();
  });

  it('restores a stored token once', async () => {
    const getMe = vi.fn(async () => ME);
    const { store } = setup(getMe, 'stored');
    await store.getState().restore();
    await store.getState().restore();
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(store.getState().status).toBe('connected');
  });

  it('stays disconnected when there is nothing to restore', async () => {
    const getMe = vi.fn(async () => ME);
    const { store } = setup(getMe);
    await store.getState().restore();
    expect(getMe).not.toHaveBeenCalled();
    expect(store.getState().status).toBe('disconnected');
  });

  it('forget clears the token and ignores a connect still in flight', async () => {
    let resolve: (me: ArenaMe) => void = () => undefined;
    const { store, credentials } = setup(() => new Promise((r) => (resolve = r)));
    const pending = store.getState().connect('token', true);
    store.getState().forget();
    resolve(ME);
    await expect(pending).resolves.toBe(false);
    expect(credentials.setToken).not.toHaveBeenCalled();
    expect(store.getState().status).toBe('disconnected');
  });

  it('re-stores the connected token when Remember changes', async () => {
    const { store, credentials } = setup(async () => ME);
    await store.getState().connect('token', false);
    store.getState().setRemember(true);
    expect(credentials.setToken).toHaveBeenLastCalledWith('arena', 'token', { remember: true });
    expect(store.getState().remember).toBe(true);
  });
});
