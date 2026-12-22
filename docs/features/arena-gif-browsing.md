# Browsing large Are.na GIF channels

Proposal for the Library. No changes to project files, undo, or mode rendering.

## What accumulates

A local Playwright probe mounted the existing `ImageTile` components in
`TILE_GRID` inside a 750 × 550 px scroller. Each URL returned a synthetic
two-frame 240 × 240 GIF. With Load previews enabled, the probe appended
24 tiles at a time, scrolled to the end, and sampled after 500 ms.

| Tiles visited | Visible | Loaded original images still mounted in Chromium | In WebKit |
| ---: | ---: | ---: | ---: |
| 24 | 24 | 24 | 24 |
| 96 | 24 | 96 | 96 |
| 192 | 24 | 192 | 192 |

With previews off initially, the first page requested zero originals.
Switching previews off after eight pages left zero loaded original images
in the grid. This measures DOM image sources and successful loads. The probe
didn't measure decoder memory, reproduce a crash, or exercise native Tauri.

- `ArenaBrowser.tsx` appends pages and renders every entry. In
  `ArenaTiles.tsx`, Load previews bypasses the 400 ms dwell for every heavy
  tile, including disabled ones. Lazy loading delays initial work. No code
  detaches the original on viewport exit. The 300-entry session cache limits
  still URLs only.
- `LibraryThumb.tsx` disconnects its observer on first intersection and
  keeps an object URL for the original until unmount or hash change. Moving
  GIFs into IndexedDB alone leaves the same problem in saved folders.
- A single 1080 × 1080 RGBA frame takes about 4.45 MiB. Even one such
  buffer per 192 images would total 854 MiB. Actual browser retention varies.

## First change to ship

1. Keep placeholders for unseen heavy items by default. Show available
   stills immediately. Change Load previews to **Load stills** for visible
   tiles. Explain that a first visit may download full GIFs. Keep page
   requests explicit. Never start downloads for disabled items or Select all.
2. Observe entry and exit in the scroll pane. Keep tile buttons and selection
   metadata in place. Detach media outside the viewport plus one row. Release
   object URLs when their last consumer leaves. Apply this to saved folders
   and search too. Stop work when the Library closes or the view changes.
3. Give one visible hovered or keyboard-focused tile the animation slot
   after dwell. Stop on exit, blur, or scroll out of view. Prioritize that
   tile over still generation. Start with two concurrent original fetches
   total and one still generation at a time. Drop stale queued items, abort
   unneeded work, and share duplicate requests across consumers. Pause
   background work during imports. A failed preview should be retryable.
4. Generate a small square cover crop (e.g. 240 × 240 maximum) and release
   the source promptly. The current short-side scaling can produce very
   wide or tall stills. If profiling still shows layout or selection lag,
   window entire grid rows while preserving focus, responsive columns,
   range selection and arrow navigation across unmounted rows.

## Local storage without folder membership

Use a disposable IndexedDB cache in both the browser and Tauri. Start with
a separate database to isolate folder deletion, import rollback and storage
accounting. Never put unfiled previews directly in the folder repository.

| Data | Starting policy |
| --- | --- |
| Stills | Keep up to 50 MiB across sessions for fast rescanning. |
| Original GIFs | Offer **Keep recent GIFs on this device** with a 512 MiB limit. Only retain successfully validated originals already requested for previews. |
| Folder originals | Keep existing ownership and deduplication. Never evict these to make room for browsing. |

Scope lookups by account, block ID and original version (use a fingerprint
of the exact original URL and available size metadata initially). Never
store the token. Only reuse bytes when the actual fetched source matches
the original. A resized thumbnail is never an import source. Check existing
folder assets first when an exact match is known. Reuse the validation in
`assetImport.ts` and credential-free capped reads in `browserFetchBytes.ts`.
On Add to folder, feed cached bytes through the normal import checks and
remove the disposable original after successful commit. Cancellation must
leave folder ownership unchanged.

Evict least recently used entries by byte size. Reserve storage for imports,
drop disposable data first on quota pressure, and continue in memory when
storage is unavailable. Show usage and **Clear browsing cache** separately
from folders. Clear private browse data on Forget token or account change,
including pending writes. Explain local retention before enabling it.
A cache can disappear. If users want guaranteed access without revisiting
a channel, offer an explicit **Save locally** action and an **Unfiled** view
later, with durable ownership, deletion controls and offline metadata.

## How to verify

Repeat the probe with 1,000 mixed tiles, rapid scrolling, backtracking,
keyboard focus, channel switches and repeated modal closes. Include large,
long and malformed GIFs. Check Chromium and the native WKWebView while a
composition plays. Track frame times, process memory, requests, outstanding
jobs and live object URLs. Expect at most one animated tile, bounded work
independent of page count, and memory that levels off across repeated passes.
Check warm revisits and import for zero redundant original downloads on cache
hits. Exercise quota failure, eviction, sign-out, cancelled imports and
folder deletion with shared assets. Verify cache clearing preserves folders.
