import { describe, expect, it } from 'vitest';
import type { LibraryImageMimeType } from '../types';
import {
  LIBRARY_DESTINATION_RULES,
  classifyLibraryItem,
  countLibraryItems,
  describeLoadResult,
  describeNothingUsable,
  describeUsable,
  isCleanLoad,
  keptAfterAppend,
  keptAfterReplace,
  selectAcceptedFiles,
} from './libraryDestinations';

const item = (mimeType: LibraryImageMimeType, animated: boolean) => ({ mimeType, animated });
const animatedGif = item('image/gif', true);
const staticGif = item('image/gif', false);
const png = item('image/png', false);
const jpeg = item('image/jpeg', false);
const animatedWebp = item('image/webp', true);

const file = (name: string, type: string) => new File([new Uint8Array([1])], name, { type });

describe('classifyLibraryItem', () => {
  it('accepts every library format for image destinations', () => {
    for (const candidate of [animatedGif, staticGif, png, jpeg, animatedWebp]) {
      expect(classifyLibraryItem(candidate, 'image')).toBe('accepted');
    }
  });

  it('accepts static and animated GIFs but no other format for GIF destinations', () => {
    expect(classifyLibraryItem(animatedGif, 'gif')).toBe('accepted');
    expect(classifyLibraryItem(staticGif, 'gif')).toBe('accepted');
    expect(classifyLibraryItem(png, 'gif')).toBe('unsupportedFormat');
    expect(classifyLibraryItem(animatedWebp, 'gif')).toBe('unsupportedFormat');
  });

  it('accepts only multi-frame GIFs for animated-GIF destinations', () => {
    expect(classifyLibraryItem(animatedGif, 'animatedGif')).toBe('accepted');
    expect(classifyLibraryItem(staticGif, 'animatedGif')).toBe('static');
    expect(classifyLibraryItem(jpeg, 'animatedGif')).toBe('unsupportedFormat');
    // Animated WebP is animated but not a GIF; the GIF decoders never see it.
    expect(classifyLibraryItem(animatedWebp, 'animatedGif')).toBe('unsupportedFormat');
  });
});

describe('LIBRARY_DESTINATION_RULES', () => {
  it('matches each destination action’s filter', () => {
    expect(LIBRARY_DESTINATION_RULES).toEqual({
      polygonTextureFolder: 'image',
      flythrough: 'gif',
      tunnel: 'image',
      rings: 'image',
      kaleido: 'image',
      gifVoronoi: 'animatedGif',
      landscapeTerrain: 'animatedGif',
      landscapeSky: 'animatedGif',
      grid: 'animatedGif',
      glitch: 'animatedGif',
      paint: 'animatedGif',
    });
  });
});

describe('countLibraryItems', () => {
  it('splits skipped items by reason', () => {
    const items = [animatedGif, animatedGif, staticGif, png, animatedWebp];
    expect(countLibraryItems(items, 'animatedGif')).toEqual({ total: 5, accepted: 2, static: 1, unsupportedFormat: 2 });
    expect(countLibraryItems(items, 'gif')).toEqual({ total: 5, accepted: 3, static: 0, unsupportedFormat: 2 });
    expect(countLibraryItems(items, 'image')).toEqual({ total: 5, accepted: 5, static: 0, unsupportedFormat: 0 });
  });

  it('counts an empty folder', () => {
    expect(countLibraryItems([], 'animatedGif')).toEqual({ total: 0, accepted: 0, static: 0, unsupportedFormat: 0 });
  });
});

describe('selectAcceptedFiles', () => {
  it('keeps accepted files in folder order, paired with their own items', () => {
    const entries = [
      { item: animatedGif, file: file('a.gif', 'image/gif') },
      { item: png, file: file('b.png', 'image/png') },
      { item: staticGif, file: file('c.gif', 'image/gif') },
      { item: animatedGif, file: file('d.gif', 'image/gif') },
    ];
    expect(selectAcceptedFiles(entries, 'animatedGif').map((f) => f.name)).toEqual(['a.gif', 'd.gif']);
    expect(selectAcceptedFiles(entries, 'gif').map((f) => f.name)).toEqual(['a.gif', 'c.gif', 'd.gif']);
    expect(selectAcceptedFiles(entries, 'image')).toHaveLength(4);
    expect(selectAcceptedFiles([], 'image')).toEqual([]);
  });
});

describe('summary copy', () => {
  it('describes usable counts for the popover', () => {
    expect(describeUsable(countLibraryItems([animatedGif, animatedGif], 'animatedGif'))).toBe('2 items');
    expect(describeUsable(countLibraryItems([animatedGif, png, staticGif], 'animatedGif'))).toBe('3 items · 1 usable');
    expect(describeUsable(countLibraryItems([png], 'image'))).toBe('1 item');
    expect(describeUsable(countLibraryItems([], 'image'))).toBe('0 items');
  });

  it('reports a clean load', () => {
    const counts = countLibraryItems([animatedGif, animatedGif], 'animatedGif');
    expect(describeLoadResult(counts, 'animatedGif', 2)).toBe('2 loaded');
    expect(isCleanLoad(counts, 2)).toBe(true);
  });

  it('reports what the destination kept when flagged-animated GIFs fail to decode', () => {
    const counts = countLibraryItems([animatedGif, animatedGif, animatedGif, staticGif], 'animatedGif');
    expect(describeLoadResult(counts, 'animatedGif', 1))
      .toBe('1 loaded · 1 static image skipped (this mode needs animated GIFs) · 2 couldn’t be decoded');
    expect(describeLoadResult(countLibraryItems([animatedGif], 'animatedGif'), 'animatedGif', 0)).toBe('0 loaded · 1 couldn’t be decoded');
    expect(isCleanLoad(countLibraryItems([animatedGif, animatedGif], 'animatedGif'), 1)).toBe(false);
    expect(isCleanLoad(countLibraryItems([animatedGif], 'animatedGif'), 0)).toBe(false);
  });

  it('clamps a kept count outside what was handed over', () => {
    const counts = countLibraryItems([animatedGif, staticGif], 'animatedGif');
    // A concurrent append to the destination must not inflate the count.
    expect(describeLoadResult(counts, 'animatedGif', 5)).toBe('1 loaded · 1 static image skipped (this mode needs animated GIFs)');
    expect(describeLoadResult(counts, 'animatedGif', -3)).toBe('0 loaded · 1 static image skipped (this mode needs animated GIFs) · 1 couldn’t be decoded');
    expect(describeLoadResult(counts, 'animatedGif', Number.NaN)).toBe('0 loaded · 1 static image skipped (this mode needs animated GIFs) · 1 couldn’t be decoded');
    expect(isCleanLoad(counts, 1)).toBe(false);
  });

  it('reports static images skipped by an animated-GIF destination', () => {
    const counts = countLibraryItems([...Array(12).fill(animatedGif), staticGif, staticGif, staticGif], 'animatedGif');
    expect(describeLoadResult(counts, 'animatedGif', 12)).toBe('12 loaded · 3 static images skipped (this mode needs animated GIFs)');
  });

  it('names the skip reason when it is uniform and falls back to “images” when mixed', () => {
    expect(describeLoadResult(countLibraryItems([animatedGif, png], 'gif'), 'gif', 1))
      .toBe('1 loaded · 1 non-GIF image skipped (this mode needs GIFs)');
    expect(describeLoadResult(countLibraryItems([animatedGif, staticGif], 'animatedGif'), 'animatedGif', 1))
      .toBe('1 loaded · 1 static image skipped (this mode needs animated GIFs)');
    expect(describeLoadResult(countLibraryItems([animatedGif, staticGif, animatedWebp], 'animatedGif'), 'animatedGif', 1))
      .toBe('1 loaded · 2 images skipped (this mode needs animated GIFs)');
  });

  it('explains why nothing was loaded', () => {
    expect(describeNothingUsable('Mixed', countLibraryItems([animatedGif], 'animatedGif'), 'animatedGif')).toBeNull();
    expect(describeNothingUsable('Empty', countLibraryItems([], 'image'), 'image')).toBe('“Empty” is empty. Add images to it in the Library.');
    expect(describeNothingUsable('Stills', countLibraryItems([png, jpeg, staticGif], 'animatedGif'), 'animatedGif'))
      .toBe('“Stills” has no animated GIFs this mode can use (3 images skipped).');
    expect(describeNothingUsable('Pngs', countLibraryItems([png, jpeg], 'gif'), 'gif'))
      .toBe('“Pngs” has no GIFs this mode can use (2 non-GIF images skipped).');
  });
});

describe('kept counts', () => {
  it('reads the destination size after a replace', async () => {
    let assets = ['old', 'old'];
    const kept = await keptAfterReplace(async () => { assets = ['a', 'b', 'c']; }, () => assets.length);
    expect(kept).toBe(3);
  });

  it('reads the growth after an append, including decode drops', async () => {
    const assets = ['old'];
    // Three files handed over; the action dropped one that failed to decode.
    const kept = await keptAfterAppend(async () => { assets.push('a', 'b'); }, () => assets.length);
    expect(kept).toBe(2);
  });

  it('propagates an action failure instead of reporting a count', async () => {
    await expect(keptAfterReplace(async () => { throw new Error('bad gif'); }, () => 0)).rejects.toThrow('bad gif');
    await expect(keptAfterAppend(async () => { throw new Error('bad gif'); }, () => 0)).rejects.toThrow('bad gif');
  });
});
