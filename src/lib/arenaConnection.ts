import { browseCache } from './browseCache';
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { ArenaError, createArenaClient, type ArenaClient, type ArenaMe } from './arena';
import { forgetToken, getToken, isTokenRemembered, setToken } from './credentials';
import { libraryErrorCopy, type ErrorCopy } from './libraryCopy';

// Are.na connection state shared by the Settings and Library modals. It is UI
// platform state: never part of the document store, undo history, or
// `.slapchop` files. The token itself stays in credentials.ts; this store
// only knows whether one is connected and who it belongs to.

export type ArenaConnectionStatus = 'disconnected' | 'checking' | 'connected' | 'error';

export interface ArenaConnectionState {
  status: ArenaConnectionStatus;
  me: ArenaMe | null;
  error: ErrorCopy | null;
  /** The Remember toggle. Mirrors localStorage once a token is connected. */
  remember: boolean;
  /** Validates `token` with Are.na and stores it only if Are.na accepts it. */
  connect: (token: string, remember: boolean) => Promise<boolean>;
  /** Validates a stored (remembered or session) token once, if there is one. */
  restore: () => Promise<void>;
  setRemember: (remember: boolean) => void;
  forget: () => void;
  /** Browsing hit a 401: the stored token no longer works. */
  markUnauthorized: () => void;
}

export interface ArenaConnectionDeps {
  createClient: (readToken: () => string | null) => ArenaClient;
  credentials: {
    getToken: typeof getToken;
    setToken: typeof setToken;
    forgetToken: typeof forgetToken;
    isTokenRemembered: typeof isTokenRemembered;
  };
}

// The same printable, header-safe rule credentials.setToken enforces. Checked
// before the network call so a pasted line break reads as "doesn't look valid"
// rather than as a failed connection (fetch rejects such header values).
const TOKEN_SHAPE = /^[\x21-\x7e]{1,512}$/;

export function createArenaConnectionStore(deps: ArenaConnectionDeps): UseBoundStore<StoreApi<ArenaConnectionState>> {
  // Drops results from a connect/restore that a newer one (or Forget) superseded.
  let generation = 0;

  return create<ArenaConnectionState>()((set, get) => ({
    status: 'disconnected',
    me: null,
    error: null,
    remember: deps.credentials.isTokenRemembered('arena'),

    async connect(token, remember) {
      const candidate = token.trim();
      const mine = ++generation;
      if (!TOKEN_SHAPE.test(candidate)) {
        set({ status: 'error', me: null, error: { title: 'Token not valid', detail: 'That doesn’t look like an Are.na token. Paste it exactly as shown, without spaces or line breaks.' } });
        return false;
      }
      set({ status: 'checking', error: null });
      try {
        const me = await deps.createClient(() => candidate).getMe();
        if (mine !== generation) return false;
        deps.credentials.setToken('arena', candidate, { remember });
        set({ status: 'connected', me, error: null, remember });
        return true;
      } catch (error) {
        if (mine !== generation) return false;
        // A rejected candidate leaves any previously connected token in place.
        const previous = get().me;
        set({ status: previous ? 'connected' : 'error', error: libraryErrorCopy(error, 'connect') });
        return false;
      }
    },

    async restore() {
      const { status } = get();
      if (status === 'connected' || status === 'checking') return;
      if (deps.credentials.getToken('arena') === null) {
        set({ status: 'disconnected', me: null });
        return;
      }
      const mine = ++generation;
      set({ status: 'checking', error: null });
      try {
        const me = await deps.createClient(() => deps.credentials.getToken('arena')).getMe();
        if (mine !== generation) return;
        set({ status: 'connected', me, error: null });
      } catch (error) {
        if (mine !== generation) return;
        if (error instanceof ArenaError && error.kind === 'aborted') return;
        set({ status: 'error', me: null, error: libraryErrorCopy(error, 'connect') });
      }
    },

    setRemember(remember) {
      const token = deps.credentials.getToken('arena');
      if (token === null || get().status !== 'connected') {
        set({ remember });
        return;
      }
      try {
        deps.credentials.setToken('arena', token, { remember });
        set({ remember, error: null });
      } catch (error) {
        set({ error: libraryErrorCopy(error, 'connect') });
      }
    },

    forget() {
      generation += 1;
      try {
        deps.credentials.forgetToken('arena');
        set({ status: 'disconnected', me: null, error: null, remember: false });
      } catch (error) {
        // The session copy is already gone; only the remembered copy failed to clear.
        set({ status: 'error', me: null, error: libraryErrorCopy(error, 'connect'), remember: deps.credentials.isTokenRemembered('arena') });
      }
    },

    markUnauthorized() {
      generation += 1;
      set({ status: 'error', me: null, error: libraryErrorCopy(new ArenaError('unauthorized', 'unauthorized', { status: 401 }), 'browse') });
    },
  }));
}

export const useArenaConnection = createArenaConnectionStore({
  createClient: (readToken) => createArenaClient({ getToken: readToken }),
  credentials: { getToken, setToken, forgetToken, isTokenRemembered },
});

useArenaConnection.subscribe((state, previous) => {
  if (state.me?.id !== previous.me?.id || (state.status === 'disconnected' && previous.status !== 'disconnected')) {
    void browseCache.connect(state.me?.id ?? null);
  }
});
