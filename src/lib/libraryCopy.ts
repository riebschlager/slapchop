import type { RemoteImageCandidate, RemoteImportResult } from './assetImport';
import { ArenaError, type ArenaBlockState, type ArenaUnsupportedReason } from './arena';
import { CredentialError } from './credentials';

// User-facing copy for the Settings and Library modals. Every message is
// composed here from error kinds and numbers only. Text from the server, or
// from an Error's message, is never passed through, so a token can't be
// echoed back into the UI.

export interface ErrorCopy {
  title: string;
  detail: string;
}

function waitPhrase(ms: number | null): string {
  if (ms === null) return 'Wait a minute, then try again.';
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  return `Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`;
}

/**
 * Copy for a failed Are.na request. `context` changes the wording of
 * "not found" and "unauthorized", which mean different things while
 * connecting than while browsing. Returns null for `aborted`, which is
 * expected (navigation or close) and must not show an error.
 */
export function arenaErrorCopy(error: ArenaError, context: 'connect' | 'browse'): ErrorCopy | null {
  switch (error.kind) {
    case 'aborted':
      return null;
    case 'missingToken':
      return context === 'connect'
        ? { title: 'No token', detail: 'Paste an Are.na personal access token first.' }
        : { title: 'Not connected', detail: 'Connect your Are.na account in Settings to browse channels.' };
    case 'unauthorized':
      return context === 'connect'
        ? { title: 'Token rejected', detail: 'Are.na didn’t accept that token. Check that you copied all of it, or create a new one.' }
        : { title: 'Connection expired', detail: 'Are.na no longer accepts the saved token. Reconnect in Settings.' };
    case 'premiumRequired':
      return { title: 'Premium only', detail: 'This needs an Are.na Premium subscription. Browsing channels works on every plan.' };
    case 'forbidden':
      return { title: 'No access', detail: 'This Are.na account can’t open that. The channel may be private to someone else.' };
    case 'notFound':
      return context === 'connect'
        ? { title: 'Account not found', detail: 'Are.na couldn’t find the account for that token.' }
        : { title: 'Channel not found', detail: 'That channel doesn’t exist, or it’s private to another account. Check the URL or slug.' };
    case 'rateLimited':
      return { title: 'Slow down', detail: `Are.na’s limit of 120 requests a minute was reached. ${waitPhrase(error.retryAfterMs)}` };
    case 'network':
      return { title: 'Can’t reach Are.na', detail: 'Check your internet connection, then try again.' };
    case 'malformed':
      return { title: 'Unexpected response', detail: 'Are.na sent a response Slapchop doesn’t understand. Try again later.' };
    case 'http':
      return {
        title: 'Are.na error',
        detail: error.status !== null && error.status >= 500
          ? `Are.na is having trouble (HTTP ${error.status}). Try again shortly.`
          : `Are.na returned HTTP ${error.status ?? 'error'}.`,
      };
  }
}

/** Copy for anything a connect or browse action can throw. */
export function libraryErrorCopy(error: unknown, context: 'connect' | 'browse'): ErrorCopy | null {
  if (error instanceof ArenaError) return arenaErrorCopy(error, context);
  // CredentialError messages name only the provider (see credentials.ts).
  if (error instanceof CredentialError) return { title: 'Token not saved', detail: error.message };
  return { title: 'Something went wrong', detail: 'An unexpected error occurred. Details are in the developer console.' };
}

export function unsupportedReasonCopy(reason: ArenaUnsupportedReason, blockType: string): string {
  switch (reason) {
    case 'unsupportedType':
      return blockType === 'unknown' ? 'Not an image' : `${blockType} blocks can’t be imported`;
    case 'unsupportedFormat':
      return 'Not a GIF, PNG, JPEG, or WebP';
    case 'notReady':
      return 'Still processing on Are.na';
    case 'malformed':
      return 'Are.na sent incomplete data';
  }
}

export function blockStateCopy(state: ArenaBlockState): string | null {
  if (state === 'processing') return 'Still processing on Are.na';
  if (state === 'failed') return 'Are.na failed to process this image';
  return null;
}

// --------------------------------------------------------------- imports

export interface ImportFailureCopy {
  message: string;
  /** Whether a manual Retry is offered. Never true for WAF blocks. */
  retryable: boolean;
}

/** Null for `ok`. */
export function importResultCopy<C extends RemoteImageCandidate>(result: RemoteImportResult<C>): ImportFailureCopy | null {
  switch (result.kind) {
    case 'ok':
      return null;
    case 'aborted':
      return { message: 'Cancelled', retryable: true };
    case 'network':
      return { message: 'Download failed. Check your connection.', retryable: true };
    case 'http':
      return {
        message: result.status === 404 || result.status === 410
          ? 'The original file is gone from Are.na’s image host.'
          : `The image host returned HTTP ${result.status}.`,
        retryable: result.status === 408 || result.status === 429 || result.status >= 500,
      };
    case 'blocked':
      // The host served a bot challenge instead of the image. Retrying from
      // here would hit the same challenge, so only the block link is offered.
      return { message: 'Are.na’s image host blocked the download with a bot check. Open the block on Are.na, or try again later.', retryable: false };
    case 'tooLarge':
      return { message: result.detail, retryable: false };
    case 'unsupportedType':
      return { message: result.detail, retryable: false };
    case 'disallowedUrl':
      return { message: 'The image isn’t hosted on Are.na’s image server, so it wasn’t downloaded.', retryable: false };
  }
}

// ----------------------------------------------------------------- format

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}
