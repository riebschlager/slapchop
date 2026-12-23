# Phase 1 · GIF catalog

The catalog answers two different questions. **What can be measured?** The
studio decodes every composited frame. **What could this do in a scene?**
A person or local vision model can attach interpretations to the same content ID.
Search works with either level of detail. The studio, its IndexedDB library
and the project format have no dependency on these files.

## First run

Use the [agent installation](README.md#run-from-the-repository-root) with
Node 22.23 or newer, both npm installs and Playwright Chromium. Run the
following from the repository root. No extra packages or keys are needed.

```sh
cd tools/agent
npm run check
npm test
npm run -s catalog -- demo
open tmp/demo-catalog/shortlist.png
```

The demo adds three original fixtures to the three Oracle GIFs. It seeds
editable notes once, writes previews and prints full IDs and scored matches
for five briefs. On restricted macOS hosts where normal Chromium cannot
launch, append `--single-process` to browser commands and use
`npm test -- --single-process`. This reduces process isolation. Use only
with trusted media. Catalog commands below assume the tools/agent directory.
Use absolute paths when calling npm with --prefix from elsewhere.

## Automatic updates

After installing both packages with `npm ci` and installing Playwright Chromium,
use these commands from **the repository root** or **tools/agent**. Run one at a time.

```sh
npm run catalog:watch    # continuous index and enrichment, Ctrl-C to stop
npm run catalog:sync     # index once, no vision
npm run catalog:enrich   # process all pending images in the existing manifest
```

These read the [local MCP configuration](MCP.md#register-with-codex) from
`.codex/config.toml` and inherit its `--single-process` setting for trusted GIFs.
Alternatively export both `SLAP_SOURCE` and `SLAP_CATALOG` as absolute paths.
The existing manifest's folder selection is reused. A new catalog scans the
entire source. Subfolders are recursive. To add a new top-level folder to a
restricted selection, stop the watcher and specify **the complete list**:

```sh
SLAP_FOLDERS='originals,dance,new-set' npm run catalog:watch
```

A successful index saves this selection. Omitted paths become missing.
A writer lock protects the catalog during watch, sync, index and enrichment.
MCP searches can continue and read each published manifest without a restart.
After a crash allow a minute for the lock to expire. Keep synced folders
available offline. The watcher runs in the foreground only.

The watcher polls GIF metadata every two seconds while idle, waits for two
matching snapshots and rechecks before publishing. A missing directory delays
the scan. The watcher rechecks the full library every 30 minutes. Per-file
errors appear in the report and don't stop other GIFs. One-shot commands exit
2 on partial success. It processes one pending vision job between scans,
skips cached annotations and retries unavailable services after a minute.
Failed assets are retried in later batches. Existing manual fields always win.

- On macOS with Xcode command line tools, the default `apple-vision` runs
  Swift and Vision on a cached thumbnail locally. It records up to eight
  subject labels at confidence 0.25 or higher. Some frames yield no labels.
  It preserves current LM Studio descriptions. No model download or server
  is needed for this mode.
- For motion descriptions, load a trusted local vision model in LM Studio
  and run `SLAP_MODEL=auto npm run catalog:watch` (the default on other
  platforms). Auto requires exactly one loaded vision instance. Otherwise
  set `SLAP_MODEL` to its instance ID. Set `SLAP_PORT` for a port other
  than 1234. LM Studio receives timed contact sheets on loopback. Successful
  descriptions replace Apple labels. Avoid servers that forward requests.
- Use `SLAP_MODEL=off npm run catalog:watch` for indexing only.

## Index and inspect

```sh
SOURCE="$HOME/Pictures/GIFs"
CAT="$PWD/tmp/my-catalog"
npm run -s catalog -- index --source "$SOURCE" --catalog "$CAT"
npm run -s catalog -- search 'quiet mundane counterpoint' --catalog "$CAT" --sheet
npm run -s catalog -- search --catalog "$CAT" --filters '{"transparent":true,"minMotion":1,"color":"red"}'
npm run -s catalog -- search 'hypnotic' --catalog "$CAT" --filters '{"maxLuminance":0.35,"discontinuity":false}' --offset 0 --limit 5
npm run -s catalog -- board 'religious experience on the internet in 1997|quiet mundane counterpoint|ridiculous centerpiece' --catalog "$CAT"
ID=59e53b6a861be848497910f2f0b80fbf4ded5a76cd3a0344d2b38343b2a85cd3
npm run -s catalog -- inspect "$ID" --catalog tmp/demo-catalog
npm run -s catalog -- search --contrast "$ID" --catalog tmp/demo-catalog
```

- Repeat the same index command to update or resume. Use an empty dedicated
  catalog outside the source tree. Source and catalog cannot contain each other.
  Optional `--folders 'set-a,set-b'` limits a scan to relative subtrees.
  A run is a complete snapshot of that selection. Omitted paths become missing.
  An unreadable directory stops publication so a partial scan cannot silently
  erase the active set. Individual read errors appear in the report.
- One writer per catalog. Use trusted local directories. Source files open
  read-only, directory traversal skips links, and bytes are rehashed on every
  pass. Duplicate paths share one analysis. Old paths stay searchable as
  aliases. If the content changes, the new ID gets its own annotations.
  Missing IDs remain inspectable. `resolveAsset` tries current aliases and
  verifies bytes again before handing them to a caller.
- Indexing publishes both images, then an analysis checkpoint per ID, then the
  complete manifest via sibling temporary files and rename. On interruption
  rerun the command. Failures retry on subsequent runs. Deleting an individual
  checkpoint or preview schedules a fresh decode. Old checkpoints, orphan
  temporary files and missing records are retained. Back up overrides before
  removing a catalog. Changing the absolute root requires a separate catalog.
- JSON goes to stdout, timing and Node peak RSS to stderr. Exit 2 means
  per-file errors with partial success. Exit 1 means a command failure.
  Search, inspect and cached reindexing need no running browser.
- Private paths, annotations and previews live in the catalog. Index creates
  a local catch-all .gitignore in a fresh catalog. Keep sources outside Git.
  The default examples use the ignored tmp tree. No media enters the hosted
  app. Sending a preview to an agent later can expose it to that agent's model.

## Manifest v1

The [record types](catalog/types.ts) and [metrics](catalog/measure.ts) define
the JSON. The top level contains `version: 1`, `source` (SHA-256 of canonical
root path), `folders`, `assets` sorted by ID and `errors` with relative path and
reason. Unknown versions are rejected. Each asset has a lowercase 64-hex
SHA-256 `id`, `bytes`, historical `aliases`, live `paths` (empty if missing),
`analyzer` revision, `measured` or `error`, and optional `vision`. Oversized
raw files and unreadable inputs are reported without loading or hashing them.
Files named ID.analysis.json, ID.thumb.png and ID.sheet.png are local caches.
Bump the analyzer revision for decoder, metrics or preview changes.

| Measured fields | Meaning |
| --- | --- |
| width, height, aspect, frames, delays, duration | Pixels, width/height, count, effective frame delays and total ms. Studio short delays under 20 ms become 100 ms. |
| transparent, coverage, bounds, center | Any nonopaque pixel, time-weighted mean alpha, union [left, top, exclusive right, exclusive bottom] in pixels, normalized alpha centroid from top left. Empty content has null bounds and center. Opaque centroids do not locate subjects. |
| palette, luminance, saturation | Eight heaviest 3-bit-per-channel bins with mean hex and fraction of all visible mass. Alpha × time weighting excludes hidden RGB. Luma uses Rec.709 coefficients on encoded RGB. Saturation uses HSV. Both range 0–1 and can be null. |
| density | Fraction of horizontal neighbor pairs per canvas pixel with premultiplied luma difference over 0.1, weighted by delay. A texture proxy sensitive to orientation. |
| motion, activity, peak, variation | Sum of mean per-pixel maximum premultiplied RGBA differences per second including wrap, 3×3 row-major fractions of total change, largest step and standard deviation of steps. Flicker and camera changes count too. |
| normal, wrap, discontinuity | Mean interior step, last-to-first step, warning when wrap exceeds both 0.025 and twice normal. A diagnostic, never a guarantee of seamlessness. |
| samples, thumb | Zero-based sheet indices and actual start ms, and thumbnail frame index. Eight equal-time targets plus last frame and strongest remaining transitions, deduplicated to at most 12. Thumbnail favors coverage × square root of dwell time. |

The separate browser entry uses Phase 0 in-memory routing and
`parseGifFile` from the studio. No listening socket, credentials or web
requests are needed. Preflight walks GIF blocks before decoding. Limits are
20 MiB raw, 2048 px per side, 600 frames, 192 MiB RGBA snapshots and 30 s
per analysis after browser startup. Single-frame GIFs are reported. One job
runs at a time. Bitmaps close after use, and Chromium recycles every 20 jobs
or after an analysis failure. These ceilings exclude canvas, decoder and
transport overhead. Structural checks cannot detect all pixel corruption.

## Interpretation and local vision

`overrides.json` maps IDs to partial notes plus optional source, credit and
license strings. A supplied field replaces its model counterpart including
empty arrays. Unknown rights stay unknown. Index and enrichment never edit
this file. Example matching the demo cup, measured at 192², 1,997 bytes,
delays [600,20,600,600] ms, coverage 0.068542 and motion 0.007393.

```json
{
  "59e53b6a861be848497910f2f0b80fbf4ded5a76cd3a0344d2b38343b2a85cd3": {
    "description": "A coffee cup emits one brief puff.",
    "subjects": ["coffee cup"],
    "humor": ["mundane office ritual"],
    "roles": ["deadpan counterpoint", "ridiculous centerpiece at cathedral scale"],
    "source": "Original agent fixture"
  }
}
```

The optional `vision` object records model instance, variant, prompt revision,
analyzer revision, ISO date and validated notes. The [adapter](catalog/vision.ts)
requires description (≤600 characters), confidence (0–1 or null) and arrays
of up to 12 short phrases each for subjects, references, actions, direction,
mood, energy, style, era, culture, composition, humor, roles, keywords,
alternates and uncertainty. Empty arrays represent unknowns. Confidence is
self-reported. Inspect shows raw model, manual and effective values separately.

1. Start LM Studio's local server on loopback and load a vision model with
   image and structured JSON support. Start with an 8k context if memory
   permits, one inference at a time. This is a trial setting. Verify on
   fixtures before processing private images.
2. Use a loaded instance ID reported by the models command. It checks
   [vision capability](https://lmstudio.ai/docs/developer/rest/list).
   The adapter uses [schema-constrained chat](https://lmstudio.ai/docs/developer/openai-compat/structured-output).
   Use --port to change the default 1234. Only 127.0.0.1 is accepted, redirects
   are refused. Use a trusted local server with no forwarding. No cloud fallback.
3. Inspect the raw vision field on the cup, blinking eye and pulsing star.
   Look for direction, the 20 ms puff, mistaken checkerboards, invented names
   and useful pairings. Model tags are hypotheses. Keep or correct them.

```sh
npm run -s catalog -- models
MODEL='loaded-instance-id'
npm run -s catalog -- enrich --catalog tmp/demo-catalog --model "$MODEL" --limit 6
npm run -s catalog -- inspect "$ID" --catalog tmp/demo-catalog
npm run -s catalog -- enrich --catalog "$CAT" --model "$MODEL" --limit 10
```

LM Studio enrichment posts a labeled sheet and duration. No source GIFs, paths or
manual notes enter the prompt. The adapter retries twice with backoff and
120 s per attempt, saves each success and leaves existing notes on failure.
Repeat to advance through stale or missing entries. The default batch is ten.
Use --force to refresh the first batch even with a matching cache key.
Only the latest successful model pass is stored per ID. An instance alias or
variant change invalidates the cache. Bump the prompt revision after edits.

## Retrieval and findings

Filters are ANDed. Use booleans transparent and discontinuity, numerical
minMotion, maxMotion, maxCoverage, maxLuminance, minDuration and maxDuration,
a lowercase color name (at least 2.5% palette share), or case-insensitive
substrings in subjects, mood, roles and style. A search with no text browses
available measured IDs. Default page size is five, maximum 100. The board
writes shortlist.png with rank, ID prefix and score for the first five hits
per row, up to ten briefs. Each run replaces that file. Inspect uses full IDs.

The [ranker](catalog/search.ts) matches words against subjects, keywords and
roles (5), estimated traits (4), other semantic fields (3) and aliases (1).
Synonyms get 80%. A literal semantic term unique among candidates gets four
extra points in a multiword brief. A SHA-256 tie break keeps paging stable.
The word transparent requires actual alpha. Transparency or estimated
seamlessness alone cannot satisfy a longer brief. Other matches can be partial.
Contrast adds up to ten points for opposite prominent chromatic hues multiplied
by relative motion difference. Grayscale sources lack hue. This is lexical
search with estimates, no negation parser, optical flow or embedding service.

On the development Mac, two fresh scans of four accessible collection
subfolders produced identical records. Of 54 files, 52 decoded and two
exceeded the snapshot budget. Cold runs took 26.8–28.8 seconds, one with
430 MiB peak Node RSS. Chromium memory is separate. The largest accepted
raw frame set was about 137 MiB. A warm run took 0.13–0.15 s with 52 cache
hits and zero decodes. Preview and record storage used about 21 MiB.
Normal Chromium launch was restricted here, so the tests used single-process
mode. LM Studio's server was unreachable and its daemon timed out. The
adapter passed mocked transport, invalid output, retry, cache and override
checks. Live model accuracy, latency and memory use remain unverified.

The first 1997 search retrieved only web filenames. After reviewing thumbnails
and timed sheets, we added manual interpretations to 18 private records.
Distinctive wording brought reaching hands in a cloud tunnel into the top five
alongside skull lettering and twin CRTs. The strongest counterpoint was a tiny
desktop player whose scrolling type barely moves. The dark-loop query returned
graphic cells, swirls, a galaxy, striped diamonds and roses. Only one sampled
asset had any transparency. Requiring alpha removed false positives from
the frantic red brief, leaving no real hits. The original demo returns a
red burst and plume. These are exploratory results on partially annotated
data. Test unseen briefs and review more annotations before judging recall.

[Phase 2 MCP](MCP.md) reuses this index read-only. Run the watcher or reindex with the CLI when
a GIF changes. The server checks source hashes before returning previews.
