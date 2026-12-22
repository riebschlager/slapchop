import { describe, expect, it } from 'vitest';
import { applySelectionClick, arenaThumbnailKind } from './arenaBrowse';

const ORDER = ['a', 'b', 'c', 'd', 'e'];

describe('applySelectionClick', () => {
  it('toggles a single item on plain click', () => {
    expect(applySelectionClick(new Set(), null, ORDER, 'c', false)).toEqual({ add: ['c'], remove: [], anchor: 'c' });
    expect(applySelectionClick(new Set(['c']), 'c', ORDER, 'c', false)).toEqual({ add: [], remove: ['c'], anchor: 'c' });
  });

  it('selects the inclusive range from the anchor forward and backward', () => {
    expect(applySelectionClick(new Set(['b']), 'b', ORDER, 'd', true).add).toEqual(['c', 'd']);
    expect(applySelectionClick(new Set(['d']), 'd', ORDER, 'a', true).add).toEqual(['a', 'b', 'c']);
  });

  it("applies the clicked item's new state to the range (deselect range)", () => {
    const change = applySelectionClick(new Set(['a', 'b', 'c', 'd']), 'a', ORDER, 'c', true);
    expect(change).toEqual({ add: [], remove: ['a', 'b', 'c'], anchor: 'c' });
  });

  it('acts as a plain click when the anchor belongs to another view', () => {
    expect(applySelectionClick(new Set(['zz']), 'zz', ORDER, 'b', true)).toEqual({ add: ['b'], remove: [], anchor: 'b' });
  });

  it('acts as a plain click with shift but no anchor', () => {
    expect(applySelectionClick(new Set(), null, ORDER, 'e', true).add).toEqual(['e']);
  });

  it('ignores ids that are not selectable in this view', () => {
    expect(applySelectionClick(new Set(), 'a', ORDER, 'nope', true)).toEqual({ add: [], remove: [], anchor: 'a' });
  });

  it('keeps selections made in other channels untouched', () => {
    const change = applySelectionClick(new Set(['other-1', 'a']), 'a', ORDER, 'c', true);
    expect(change.add).toEqual(['b', 'c']);
    expect(change.remove).toEqual([]);
  });
});

describe('arenaThumbnailKind', () => {
  it('treats originals-host thumbnails as heavy', () => {
    expect(arenaThumbnailKind('https://d2w9rnfcy7mm78.cloudfront.net/1/original_abc.gif?1')).toBe('heavy');
  });

  it('treats resize-service thumbnails as light', () => {
    expect(arenaThumbnailKind('https://images.are.na/abc/square.webp')).toBe('light');
  });

  it('reports none for missing or unparseable URLs', () => {
    expect(arenaThumbnailKind('https://example.org/original.gif')).toBe('none');
    expect(arenaThumbnailKind('http://images.are.na/a')).toBe('none');
    expect(arenaThumbnailKind(null)).toBe('none');
    expect(arenaThumbnailKind('not a url')).toBe('none');
  });
});
