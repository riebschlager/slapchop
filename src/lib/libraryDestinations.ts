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
  | 'paint';

// Each rule was read from the action's filter in src/store.ts or its helper:
export const LIBRARY_DESTINATION_RULES: Record<LibraryDestinationId, LibraryAcceptRule> = {
  // loadPolygonTextureFolder → imageAssetsFromFiles: image/* or a known extension.
  polygonTextureFolder: 'image',
  // replaceFlythroughAssets: GIF by type or extension; gifData is optional, so
  // a single-frame GIF still loads as a still.
  flythrough: 'gif',
  // replace/addTunnelAssets and replace/addRingsAssets → imageAssetsFromFiles.
  tunnel: 'image',
  rings: 'image',
  // gifVoronoiAssetsFromFiles: GIF, and drops any file parseGifFile rejects.
  gifVoronoi: 'animatedGif',
  // landscapeAssetsFromFiles (terrain and sky): GIF, drops parseGifFile nulls.
  landscapeTerrain: 'animatedGif',
  landscapeSky: 'animatedGif',
  // loadAnimatedGifAssets (Grid and Paint): GIF, and throws for the whole load
  // when any GIF fails to decode, so static GIFs must never reach it.
  grid: 'animatedGif',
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

/**
 * Pairs `folderToFiles` output with the manifest it was built from and keeps
 * only the files the destination accepts. `folderToFiles` returns one file per
 * item in folder order; a mismatch means the folder changed between the two
 * reads, so the load stops rather than guess which file is which.
 */
export function selectAcceptedFiles(
  items: readonly ClassifiableItem[],
  files: readonly File[],
  rule: LibraryAcceptRule,
): File[] {
  if (files.length !== items.length || files.some((file, index) => file.type !== items[index].mimeType)) {
    throw new Error('The library folder changed while it was loading. Try again.');
  }
  return files.filter((_, index) => classifyLibraryItem(items[index], rule) === 'accepted');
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

/** Status line after a successful load, e.g. "12 loaded · 3 static images skipped (this mode needs animated GIFs)". */
export function describeLoadResult(counts: LibraryItemCounts, rule: LibraryAcceptRule): string {
  const loaded = `${counts.accepted} loaded`;
  const skipped = skippedPhrase(counts);
  return skipped ? `${loaded} · ${skipped} (this mode needs ${RULE_NEEDS[rule]})` : loaded;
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
