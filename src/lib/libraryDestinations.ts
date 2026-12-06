import type { VirtualFolderItem } from '../types';

// Pure rules for loading a library virtual folder into an existing folder
// destination. The destination's own store action still decides what it
// keeps; these rules mirror each action's filter so the UI can count skipped
// items up front and hand the action only files it will accept.

/**
 * What a destination's existing `File[]` action keeps:
 * - `image`: any GIF, PNG, JPEG, or WebP (`imageAssetsFromFiles`).
 * - `gif`: GIF files of any frame count; other formats are dropped.
 * - `animatedGif`: GIFs that decode to more than one frame (`parseGifFile`
 *   returns null for a single-frame GIF, and those actions drop or reject it).
 */
export type LibraryAcceptRule = 'image' | 'gif' | 'animatedGif';

export type LibraryDestinationId =
  | 'polygonTextureFolder'
  | 'flythrough'
  | 'tunnel'
  | 'rings'
  | 'gifVoronoi'
  | 'landscapeTerrain'
  | 'landscapeSky'
  | 'grid'
  | 'glitch'
  | 'kaleido'
  | 'paint';

// Each rule was read from the action's filter in src/store.ts or its helper:
export const LIBRARY_DESTINATION_RULES: Record<LibraryDestinationId, LibraryAcceptRule> = {
  // loadPolygonTextureFolder → imageAssetsFromFiles: image/* or a known extension.
  polygonTextureFolder: 'image',
  // replaceFlythroughAssets: GIF by type or extension; gifData is optional, so
  // a single-frame GIF still loads as a still.
  flythrough: 'gif',
  // replace/addTunnelAssets, replace/addRingsAssets, and replace/addKaleidoAssets
  // → imageAssetsFromFiles.
  tunnel: 'image',
  rings: 'image',
  kaleido: 'image',
  // gifVoronoiAssetsFromFiles: GIF, and drops any file parseGifFile rejects.
  gifVoronoi: 'animatedGif',
  // landscapeAssetsFromFiles (terrain and sky): GIF, drops parseGifFile nulls.
  landscapeTerrain: 'animatedGif',
  landscapeSky: 'animatedGif',
  // loadAnimatedGifAssets (Grid, Glitch, and Paint): GIF, and throws for the whole load
  // when any GIF fails to decode, so static GIFs must never reach it.
  grid: 'animatedGif',
  glitch: 'animatedGif',
  paint: 'animatedGif',
};

export type LibraryItemVerdict = 'accepted' | 'static' | 'unsupportedFormat';

type ClassifiableItem = Pick<VirtualFolderItem, 'mimeType' | 'animated'>;

export function classifyLibraryItem(item: ClassifiableItem, rule: LibraryAcceptRule): LibraryItemVerdict {
  if (rule === 'image') return 'accepted';
  if (item.mimeType !== 'image/gif') return 'unsupportedFormat';
  if (rule === 'gif') return 'accepted';
  return item.animated ? 'accepted' : 'static';
}

export interface LibraryItemCounts {
  total: number;
  accepted: number;
  /** Single-frame GIFs a destination that needs animation skips. */
  static: number;
  /** PNG, JPEG, or WebP (animated or not) a GIF-only destination skips. */
  unsupportedFormat: number;
}

export function countLibraryItems(items: readonly ClassifiableItem[], rule: LibraryAcceptRule): LibraryItemCounts {
  const counts: LibraryItemCounts = { total: items.length, accepted: 0, static: 0, unsupportedFormat: 0 };
  for (const item of items) counts[classifyLibraryItem(item, rule)] += 1;
  return counts;
}

interface ClassifiableEntry {
  item: ClassifiableItem;
  file: File;
}

/**
 * Keeps only the files the destination accepts. Entries come from one
 * `folderToEntries` read, so each file is already paired with its item.
 */
export function selectAcceptedFiles(entries: readonly ClassifiableEntry[], rule: LibraryAcceptRule): File[] {
  return entries.filter((entry) => classifyLibraryItem(entry.item, rule) === 'accepted').map((entry) => entry.file);
}

/**
 * `kept` is what the destination reports holding from this load. It can fall
 * short of `accepted` when a file the stored flags called usable fails to
 * decode (Voronoi and Landscape drop those silently). It is clamped so a
 * concurrent edit to the destination can't report more than was handed over.
 */
function clampKept(counts: LibraryItemCounts, kept: number): number {
  return Number.isFinite(kept) ? Math.max(0, Math.min(counts.accepted, Math.round(kept))) : 0;
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

const RULE_NEEDS: Record<LibraryAcceptRule, string> = {
  image: 'images',
  gif: 'GIFs',
  animatedGif: 'animated GIFs',
};

function skippedPhrase(counts: LibraryItemCounts): string | null {
  const skipped = counts.static + counts.unsupportedFormat;
  if (skipped === 0) return null;
  if (counts.unsupportedFormat === 0) return `${plural(counts.static, 'static image')} skipped`;
  if (counts.static === 0) return `${plural(counts.unsupportedFormat, 'non-GIF image')} skipped`;
  return `${plural(skipped, 'image')} skipped`;
}

/** Popover line: what the folder holds and how much of it this destination can use. */
export function describeUsable(counts: LibraryItemCounts): string {
  const items = plural(counts.total, 'item');
  if (counts.total === 0 || counts.accepted === counts.total) return items;
  return `${items} · ${counts.accepted} usable`;
}

/**
 * Status line after the action resolved, e.g. "12 loaded · 3 static images
 * skipped (this mode needs animated GIFs) · 1 couldn’t be decoded".
 */
export function describeLoadResult(counts: LibraryItemCounts, rule: LibraryAcceptRule, kept: number): string {
  const loaded = clampKept(counts, kept);
  const undecoded = counts.accepted - loaded;
  const parts = [`${loaded} loaded`];
  const skipped = skippedPhrase(counts);
  if (skipped) parts.push(`${skipped} (this mode needs ${RULE_NEEDS[rule]})`);
  if (undecoded > 0) parts.push(`${undecoded} couldn’t be decoded`);
  return parts.join(' · ');
}

/** A load is clean when the destination kept every item in the folder. */
export function isCleanLoad(counts: LibraryItemCounts, kept: number): boolean {
  const loaded = clampKept(counts, kept);
  return loaded > 0 && loaded === counts.total;
}

/**
 * The reason not to load at all, or null when the folder has something usable.
 * The action is never called in that case, so the current library stays.
 */
export function describeNothingUsable(folderName: string, counts: LibraryItemCounts, rule: LibraryAcceptRule): string | null {
  if (counts.accepted > 0) return null;
  if (counts.total === 0) return `“${folderName}” is empty. Add images to it in the Library.`;
  const skipped = skippedPhrase(counts);
  return `“${folderName}” has no ${RULE_NEEDS[rule]} this mode can use${skipped ? ` (${skipped})` : ''}.`;
}

/**
 * Runs a replacing action and reads back how many sources the destination
 * now holds. Read-only on the destination: the action is unchanged.
 */
export async function keptAfterReplace(run: () => Promise<unknown>, count: () => number): Promise<number> {
  await run();
  return count();
}

/**
 * Runs an appending action and reads back how many sources it added. Another
 * load landing at the same moment can skew the delta; `describeLoadResult`
 * clamps it to what this load handed over.
 */
export async function keptAfterAppend(run: () => Promise<unknown>, count: () => number): Promise<number> {
  const before = count();
  await run();
  return count() - before;
}
