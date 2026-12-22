import { ARENA_ORIGINAL_HOSTS, type ArenaImageBlock } from './arena';

// Pure helpers for the Library modal's Are.na browser: selection-range math
// and the thumbnail policy. Kept free of React so they can be unit tested.

// ------------------------------------------------------------ selection

export interface SelectionChange {
  add: string[];
  remove: string[];
  /** The new shift-range anchor. */
  anchor: string;
}

/**
 * Applies one click (or Enter/Space) on `id` within the current view.
 *
 * A plain click toggles `id`. A shift-click applies the clicked item's new
 * state to every item between the anchor and `id` (inclusive), the way
 * checkbox lists in mail clients behave. `ordered` lists only the selectable
 * ids of the current view, in display order; an anchor from another view (the
 * selection persists across channels) makes a shift-click act as a plain one.
 */
export function applySelectionClick(
  selected: ReadonlySet<string>,
  anchor: string | null,
  ordered: readonly string[],
  id: string,
  shift: boolean,
): SelectionChange {
  const targetIndex = ordered.indexOf(id);
  if (targetIndex === -1) return { add: [], remove: [], anchor: anchor ?? id };
  const select = !selected.has(id);
  const anchorIndex = shift && anchor !== null ? ordered.indexOf(anchor) : -1;

  const range = anchorIndex === -1
    ? [id]
    : ordered.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1);

  const add: string[] = [];
  const remove: string[] = [];
  for (const key of range) {
    if (select && !selected.has(key)) add.push(key);
    else if (!select && selected.has(key)) remove.push(key);
  }
  return { add, remove, anchor: id };
}

/** Selection key for a block; blocks are deduplicated by id across channels. */
export function arenaSelectionKey(block: Pick<ArenaImageBlock, 'id'>): string {
  return String(block.id);
}

// ------------------------------------------------------------ thumbnails

/**
 * - `light`: a resized thumbnail on the images.are.na resize service.
 * - `heavy`: the thumbnail is served from the originals host. On GIF channels
 *   every image variant (square/small/medium/large and their 2x) is the full
 *   original, commonly 0.5–11 MB, so it is only loaded on request.
 * - `none`: Are.na has no thumbnail for this entry.
 */
export type ArenaThumbnailKind = 'light' | 'heavy' | 'none';

export function arenaThumbnailKind(thumbUrl: string | null): ArenaThumbnailKind {
  if (thumbUrl === null || !URL.canParse(thumbUrl)) return 'none';
  const url = new URL(thumbUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return 'none';
  if (url.hostname === 'images.are.na') return 'light';
  return ARENA_ORIGINAL_HOSTS.includes(url.hostname) ? 'heavy' : 'none';
}

/** How long a pointer or focus must rest on a placeholder before its animated original loads. */
export const PREVIEW_DWELL_MS = 400;
