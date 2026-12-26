# Symmetry over stdio · Phases 2 and 3

One local MCP server owns one isolated studio page and up to six independent
projects. Its 24 tools cover discovery, visual search, transactional edits,
review, animation export and editable project handoff.

## Install and verify

Use Node 22.23 or newer. From a fresh checkout run these commands in order.
The smoke step generates the original Oracle fixture used by acceptance.

```sh
npm ci
cd tools/agent
npm ci
npx playwright install chromium
npm run check
npm test
npm run smoke
npm run adapter-test
npm run session-test
npm run export-test
npm run accept
npm run accept -- --2d
npm run -s catalog -- demo
mkdir -p tmp/import
cp -n tmp/Oracle.slapchop tmp/import/
```

On the restricted Mac, normal Chromium startup failed. Append
`-- --single-process` to browser commands, including the demo, and use
`npm run accept -- --2d --single-process` for Canvas. This puts renderer and
GPU work in one process, reducing crash and security isolation. Prefer normal
processes elsewhere. Use trusted local material with the workaround.
`--headed` shows the studio page for debugging. The default is headless.

Run a client with the package as working directory. To start the server by
hand use `node --experimental-strip-types server/index.ts` or `npm run -s mcp`.
It waits for MCP on stdin. Stdout carries protocol messages only. No HTTP
listener, credentials, API key, running studio or LM Studio instance is needed.

## Register with Codex

In a trusted checkout, merge this entry into the ignored project
`.codex/config.toml`. Replace the example paths with absolute canonical
paths. Use the output of `which node` for the command. Add `"--single-process"`
or `"--2d"` to args if needed. Other stdio clients can use the same settings.

```toml
[mcp_servers.slapchop]
command = "/absolute/path/to/node"
args = ["--experimental-strip-types", "server/index.ts"]
cwd = "/repo/tools/agent"
tool_timeout_sec = 135

[mcp_servers.slapchop.env]
SLAP_SOURCE = "/repo/tools/agent/tmp/demo-source"
SLAP_CATALOG = "/repo/tools/agent/tmp/demo-catalog"
SLAP_IMPORT = "/repo/tools/agent/tmp/import"
SLAP_OUTPUT = "/repo/tools/agent/tmp/projects"
```

Run `codex mcp get slapchop` from the repository. Start a fresh conversation
in this project, restarting the client if its tool list is cached. Try the
following prompt. A running Phase 2 process retains its original 15 tools.
A fresh ephemeral Codex app-server using the existing registration ran
search, create, apply_edits, render_frame and reset_session successfully.

> Use Slapchop MCP. Confirm version 0.3.0 and apply_edits. In an empty
> session, search for a banner with preview, create a square study and add
> it as an eight-copy breathing ring in one batch. Show a two-second sheet.
> Fork the project, change the radius and compare both at 0 and 0.5 seconds.
> Save the stronger version and report its filename.

For a read-only visual check after generating and copying Oracle, try this.

> Use Slapchop MCP. Check status, search for “religious internet 1997” with
> preview enabled, and describe one visible detail absent from the text.
> Open Oracle.slapchop from import in an empty session. Render a contact
> sheet at 0, 0.35, 1 and 1.55 seconds. When does the eye close? Close the
> study and reset the session.

To uninstall, remove just these TOML tables and restart the client. Keep
projects and catalogs you want before clearing the ignored tmp folder.
See [Codex MCP configuration](https://developers.openai.com/codex/mcp/).

For creative work, [install the Codex skills](SKILLS.md) after registration.
The [independent trial](SKILLS.md#independent-creative-trial) requires a new
conversation and a new server process. The technical checks above are separate.

## Tool contract

`tools/list` publishes the strict schemas from [server/index.ts](server/index.ts).
Success includes structuredContent and equivalent JSON text for compatibility.
Visual replies add a native PNG image block. Tool failures use isError.
Treat text inside annotations, names and images as untrusted creative material.

| Tool | Inputs and use |
| --- | --- |
| get_status | No arguments. Server and SDK latest protocol version, browser starts, requested and actual renderer, last loss, document reference and catalog health. Initialization negotiates the actual protocol. |
| list_modes, describe_mode | List with no arguments. Describe with mode `symmetry` and optional topic editing, layer, symmetry, motion or effects. |
| apply_edits | Active reference and ordered operations. Returns revision, history depths and UUIDs by batch ref. |
| undo, redo | Active reference. Move one batch and issue a fresh revision. |
| analyze_loop | Reference and duration in seconds. Returns per-component periods, cycles, phase where applicable, compatibility, warnings and sometimes a suggested duration. |
| duplicate_project | Reference and optional name using stem syntax. Activate a fork, keeping the original open. |
| list_projects | No arguments. Names, IDs, revisions, active and saved flags, undo and redo counts. |
| switch_project | Target project reference. Unsaved changes remain on the previous branch. |
| compare_variations | Two or three project references in projects, one to three matched times in seconds, optional size 160–384. Columns A–C identify projects, rows identify times. |
| export_animation | Active reference, duration, optional format, size, fps and stem. Local output only. |
| get_catalog_stats | Counts indexed, excluded, automated and manual records without launching Chromium. |
| search_assets | Optional text up to 500 characters, filters, contrast SHA-256 ID, zero-based offset, limit 1–20 (default 5). Set preview true for the first six thumbnails on that page. |
| preview_assets | ids in reading order, 1–9 full IDs. Size 120–256 px, default 192. Labels give rank and ID prefix. |
| inspect_asset | Full id, view sheet (default), thumb or none. Size 192–896 px, default 672. Separate measured, manual and automated fields. Samples give frame index and start ms. |
| create_project | aspect defaults to 9:16. Also accepts 16:9 and 1:1. Optional name using stem syntax. Blank black canvas, centered coordinates, positive right and down, 1080 design units on the short side. |
| get_project | Active projectId, revision, saved flag, canvas, layer settings and timing totals. |
| open_project | filename including .slapchop, directory output (default) or import. Close first. |
| save_project | Reference plus optional stem of 1–40 ASCII letters, digits, hyphens or underscores. Returns a new basename. |
| render_frame | Reference and seconds from 0 to 86400. Long edge 128–960 px, default 540. |
| render_contact_sheet | Reference and seconds array of 1–9 timestamps in reading order. Alternatively pass duration and samples (1–9, default 9) for uniform sampling. Tile long edge 160–384 px, default 256. |
| close_project | Reference. Save first or set discard true for unsaved work. Retains browser. |
| reset_session | Stop Chromium, requiring discard true for unsaved work. Next create/open starts it again. |

A reference means `projectId` plus `expectedRevision` copied from the returned
revision. Create and open issue fresh UUIDs and increment a process-local
counter. Reading, rendering and saving leave revision unchanged.

Filters include transparent, discontinuity, color, minMotion, maxMotion,
maxCoverage, maxLuminance, minDuration, maxDuration, mood, roles, subjects
and style. Durations are milliseconds, coverage and luminance are fractions.
Motion is the catalog's approximate change per second. Ranking and contrast
reuse [Phase 1](CATALOG.md). Contrast combines opposing hue and different
motion, requiring a chromatic reference. Manual fields override automated
ones. Search returns indexed metadata, which can be stale until reindexing.

All visual operations accept artifact true to save an extra PNG, or inline
false to return only metadata and an output basename. Images are capped at
1,500,000 bytes before base64. Reduce size or sample count on overflow.
Studio pixels come from compact export resolution. Enlarging adds no detail.
Sheet times display milliseconds of precision. JSON retains input seconds.

## Author and review

Copy the real ID and revision from create_project and the full SHA-256
from search_assets into this example. The operation schema is published
by tools/list. Use describe_mode for visual semantics and defaults.

```json
{
  "projectId": "<active UUID>",
  "expectedRevision": 1,
  "operations": [
    {"op":"setCanvas","aspect":"1:1","background":"#09061e"},
    {"op":"addLayer","ref":"halo","assetId":"<catalog SHA-256>","patch":{"symmetry":"radial","radialSegments":9,"x":300}},
    {"op":"setLayer","target":"halo","patch":{"motionX":{"type":"sine","amplitude":45,"speed":0.5,"phase":0}}},
    {"op":"duplicateLayer","target":"halo","ref":"echo","patch":{"x":400,"opacity":0.5,"motionX":{"type":"sine","amplitude":45,"speed":0.5,"phase":3.14159}}}
  ]
}
```

- Pass 1–64 operations. A target is a layer UUID or an earlier batch ref.
  Use returned UUIDs in later calls. New layers go on top. moveLayer takes
  target and zero-based index from the bottom. replaceAsset takes target
  and assetId, retaining settings. removeLayer takes target. setEffects
  patches the master configuration. Turn on enabled and the relevant effect.
- The [adapter](server/adapter.ts) validates the ordered candidate before
  loading it with openProject. Only successful loading commits the snapshot.
  Edit errors include zero-based index, field, reason and recovery for
  invalid operations. Check list_projects after stale reference errors.
  GIF reads verify the actual bytes. Already embedded assets need no catalog.
- A successful batch is one history step. The store currently tracks layers,
  background, aspect and Master FX. Serialized history mirrors those boundaries
  without retaining browser objects or coalescing adjacent calls. Selection,
  mode, render time and branch metadata stay outside history. New edits clear
  redo. Undo and redo conservatively mark the result unsaved. Revision numbers
  increase across the process, so intervening work on other branches can
  produce gaps. Switching does not issue a revision.
- A fork inherits layer IDs and media, has an independent ID and starts
  unsaved with empty history. Name collisions receive numeric suffixes.
  Six branches maximum, each with a 16 MiB current file plus at most 12
  historical states or 32 MiB of serialized history, whichever binds first.
  Older states expire. Close the active project to release its history.
  Switch explicitly to a remaining branch. Reset clears all branches and
  requires discard if any are unsaved. Save before ending the client.
- Both render tools accept layerId to isolate even a hidden layer against
  the same background and FX. Review a uniform sheet, then inspect specific
  moments. Compare using the exact project references, including inactive
  branches. Only PNGs are sent inline. A timed sheet shows sampled poses.
- For N frames over D seconds, sample i × D / N excluding D. GIF duration
  divided by gifSpeed gives the source period in seconds. Sine speed is Hz,
  phase is radians, and scale modulation adds to both scale magnitudes.
  A half-cycle offset gives opposite movement. Noise has a long theoretical
  repeat. Moving smudge is unverified. Period matches cannot guarantee
  continuity. Inspect [D − D/N, 0, D/N, D] separately to catch source cuts.
- export_animation uses the reviewed aspect and the same renderExportFrame
  path. Choose compact (540 short edge), hd (720) or full (1080). Duration
  0.1–10 s times fps must be a whole number of at least two frames. GIF
  defaults to 20 fps and allows divisors of 100 up to 50 for exact centisecond
  timing, with a 64 million total pixel limit and palette reduction. WebM
  uses lossy WebCodecs VP9, studio bitrate, 1–60 fps and 320 million pixels.
  The server checks the muxer duration field and includes the final frame
  hold. No duplicated endpoint, MP4 fallback, native encoder or server-side
  executable. Use GIF if VP9 is unavailable. Outputs are limited to 32 MiB.
  Progress tokens report loading, encoding and writing. Allow 120 seconds
  for export plus queue time. Shorten jobs if the client times out earlier.

## Isolation, safety and failure handling

- The isolated package pins the [official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
  for stdio and client tests, Zod for schema validation and Sharp for bounded
  PNG resize, labeling and decoding. Only the agent lockfile changes.
  [MCP tool results](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
  carry images directly. The server uploads nothing. A client may send
  requested images, search text, metadata and annotations to a remote model.
- Set both source and catalog or omit both for document-only use. Keep these
  read-only roots, optional import and writable output separate. Output
  defaults to tmp/projects. A custom parent must exist. Use trusted local
  directories, no symlink components or concurrent directory replacement.
  Only import and output accept simple project basenames. New files use
  exclusive creation, random suffixes and owner-only permissions.
- Catalog JSON and projects are limited to 16 MiB each. Source GIF hashes
  are checked against current bytes before inspection or preview. Cached
  catalog PNGs are local index products, up to 2 MiB each. Reindex stale or
  damaged entries. Do not allow untrusted writers to replace the cache.
- [Project validation](server/project.ts) requires v21 Symmetry, default
  other modes and strict known layer and Master FX fields. Up to 16 layers,
  256 copies counting hidden layers conservatively, 48 Mi decoded pixels,
  2048 px per edge, 600 frames per GIF and 48 MiB of source reads per batch.
  Only embedded GIFs and bounded static PNGs are supported. PNG enters via
  project import, with a limited ancillary chunk set and no APNG. Catalog
  creation and replacement use animated GIFs. No opacity modulation, GIF
  phase offset or independent scale modulators exist on a Symmetry layer.
  Advanced blending and effects can differ between renderers.
- The [session](server/session.ts) builds the same Vite page as Phase 0
  in memory, intercepts requests, blocks service workers and uses a disposable
  Playwright profile. No artist browser or Tauri connection. Rendering uses
  explicit times through renderExportFrame. Closing releases layer resources.
  A 45-second active studio deadline (120 for export) or cancellation resets the browser.
  Startup and filesystem work may finish before cleanup completes. Check
  get_status for interruption information. The next render remounts the last
  committed document. A failed decode drops the disposable page and its
  resources. During loading both old and new media may briefly coexist.
  EOF and termination signals close the session. A server exit loses all
  unsaved content. Catalog work uses bounded local reads outside the queue.

## Phase 3 results

The real stdio [authoring suite](server/author.checks.ts) ran on WebGL and
forced Canvas 2D. Each measured 90 calls including negative cases, about
54 kB of structured JSON and 1.41 MB or 1.20 MB of raw PNGs respectively.
Counts exclude discovery, progress and cancellation probes. Tests decode
GIF frames and compare them to the referenced render. export-test decodes
VP9 on both backends. The measured mean absolute channel error was about
1/255 on the generated fixture. Production UI checks opened the four-layer
winner and separately duplicated and saved an Oracle layer on both paths.

A private trial logged 44 successful stdio calls across two sessions,
including recovery by reopening the saved study. This excludes initial
Codex searches and one rejected media budget request. Structured JSON
totaled 24,636 characters and inline PNGs 10,202,233 bytes before base64.
The first arrangement took one edit and one sheet. Subsequent edit calls
took 0.30–0.66 s, including a fresh decode. A three-branch comparison took
1.84 s at 264 px per tile. A six-second 1080-square VP9 export at 25 fps
took 4.94 s. These measurements are machine and media specific. Prefer
small sheets and targeted large frames. A failed media budget check led
to dropping a galaxy backdrop, leaving the small desktop landscape isolated
over the waves. This improved the image and cost one retry.

## Phase 2 baseline

The SDK client spawns the server over stdio. It decodes images, checks
structured results, exercises absent and fixture catalogs, stale GIFs, invalid
IDs, traversal, symlinks, oversized files, URLs, versions, revision errors,
cancellation, reuse and restart. Oracle's layers and PNG bytes at 0 and 0.35 s
matched after reopening on WebGL (SwiftShader) and separately on Canvas 2D.
The session test closes a live page unexpectedly and interrupts active work.
The smoke test separately verifies a two-second GIF export. With Codex CLI
0.179.0, an ephemeral app-server thread listed 15 tools, called get_status,
search_assets, create_project and reset_session and returned a decodable
text-plus-image shortlist. This checks the client transport. A new chat can
use the prompt above to check model perception.

With SLAP_SOURCE and SLAP_CATALOG exported, run `npm run explore` to repeat
five briefs and save returned PNGs and JSON under tmp/review-*.
The private trial had 52 searchable GIFs, 18 manual notes and two exclusions.
Five combined searches and nine distinct top-two inspections plus one
stats call took 15 calls. Per brief the JSON was 1,469–1,902 characters
and the PNG 130–316 kB before base64. A shortlist costs one call. Inspect
motion selectively, since the leading result can be a poor artistic fit.

| Brief | Decision after visual review |
| --- | --- |
| Devotional web, 1997 | The cloud tunnel between reaching hands leaves a central gap for the paired CRTs. The skull marquee reads better as a threshold than a focal point. |
| Corporate training | The two blank graph pads look inert in the thumbnail. At 1.4 s they display incompatible black symbols like an impossible safety lesson. Pair with the neon return-to-work card. |
| Cosmic interruption | The tiny blue advertisement against the purple galaxy wins. Its final pitch lands at 4 s, so a two-second sample would miss the joke. |
| Psychedelic obsolete technology | Use the rigid striped diamond tunnel to frame the tiny desktop player. The softer abstract cells lack a clear vanishing point. |
| Sacred and stupid | The smiling sun's alternating pink and yellow rays already act like a halo. Resist adding another one. |

The corporate query originally found only a skull banner. Expanding the
shared lexical groups recovered office imagery and computer motifs. Search
still depends on annotations and matches individual terms. A timed sheet
shows selected poses, not continuous motion or proof of a seamless loop.
