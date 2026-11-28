// Provider access tokens. Tokens live in memory for the session by default;
// "remember on this device" also writes them to localStorage, which any script
// on the same origin can read. Browser and desktop share this path: on desktop
// it is the app's WKWebView storage. A macOS Keychain adapter was considered
// and deferred (it needs a new native dependency); it would replace only the
// remembered copy, behind the same functions.
//
// Invariant: a token value never appears in a thrown error, a log line, or any
// other string this module produces. Messages name the provider only.

export type CredentialProvider = 'arena';

const PROVIDER_LABELS: Record<CredentialProvider, string> = {
  arena: 'Are.na',
};

const STORAGE_PREFIX = 'slapchop.credentials.';
// Bound the stored value so a pasted document can't be "remembered" by mistake.
export const MAX_TOKEN_LENGTH = 512;

const sessionTokens = new Map<CredentialProvider, string>();

export class CredentialError extends Error {
  readonly provider: CredentialProvider;

  constructor(provider: CredentialProvider, message: string) {
    super(message);
    this.name = 'CredentialError';
    this.provider = provider;
  }
}

export function credentialStorageKey(provider: CredentialProvider): string {
  return `${STORAGE_PREFIX}${provider}`;
}

function label(provider: CredentialProvider): string {
  return PROVIDER_LABELS[provider];
}

// localStorage is absent outside the browser and throws SecurityError when
// site data is blocked. Reads treat that as "nothing remembered"; writes that
// the user explicitly asked for report it.
function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readRemembered(provider: CredentialProvider): string | null {
  const store = storage();
  if (!store) return null;
  try {
    const value = store.getItem(credentialStorageKey(provider));
    return value && isWellFormedToken(value) ? value : null;
  } catch {
    return null;
  }
}

function removeRemembered(provider: CredentialProvider): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(credentialStorageKey(provider));
  } catch {
    throw new CredentialError(provider, `Could not clear the remembered ${label(provider)} token: site storage is unavailable.`);
  }
}

function isWellFormedToken(token: string): boolean {
  // Tokens are opaque, but must be a single printable header-safe value.
  return token.length > 0 && token.length <= MAX_TOKEN_LENGTH && /^[\x21-\x7e]+$/.test(token);
}

export function getToken(provider: CredentialProvider): string | null {
  const session = sessionTokens.get(provider);
  if (session) return session;
  const remembered = readRemembered(provider);
  if (remembered) sessionTokens.set(provider, remembered);
  return remembered;
}

export function isTokenRemembered(provider: CredentialProvider): boolean {
  return readRemembered(provider) !== null;
}

export function setToken(provider: CredentialProvider, token: string, options: { remember: boolean }): void {
  const trimmed = token.trim();
  if (!isWellFormedToken(trimmed)) {
    throw new CredentialError(
      provider,
      `That ${label(provider)} token doesn't look valid. Paste the token exactly as shown, without spaces or line breaks.`,
    );
  }

  if (options.remember) {
    const store = storage();
    if (!store) {
      throw new CredentialError(provider, `Can't remember the ${label(provider)} token: site storage is unavailable.`);
    }
    try {
      store.setItem(credentialStorageKey(provider), trimmed);
    } catch {
      // The underlying DOMException is deliberately not attached: storage
      // errors are not guaranteed to omit the value being written.
      throw new CredentialError(provider, `Can't remember the ${label(provider)} token: site storage is full or blocked.`);
    }
  } else {
    // Turning "remember" off must not leave an older copy on disk.
    removeRemembered(provider);
  }
  sessionTokens.set(provider, trimmed);
}

export function forgetToken(provider: CredentialProvider): void {
  sessionTokens.delete(provider);
  removeRemembered(provider);
}
