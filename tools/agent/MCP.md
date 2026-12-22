# Phase 2 · Slapchop over stdio

One client owns one isolated Symmetry document. Search and inspect GIFs,
review rendered PNGs, create blank studies and save or reopen supported
projects. Layer editing, branching and animation export over MCP come later.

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
npm run session-test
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
tool_timeout_sec = 60

[mcp_servers.slapchop.env]
SLAP_SOURCE = "/repo/tools/agent/tmp/demo-source"
SLAP_CATALOG = "/repo/tools/agent/tmp/demo-catalog"
SLAP_IMPORT = "/repo/tools/agent/tmp/import"
SLAP_OUTPUT = "/repo/tools/agent/tmp/projects"
```

Run `codex mcp get slapchop` from the repository. Start a fresh conversation
in this project, restarting the client if its tool list is cached. Try the
following prompt after generating and copying Oracle.

> Use Slapchop MCP. Check status, search for “religious internet 1997” with
> preview enabled, and describe one visible detail absent from the text.
> Open Oracle.slapchop from import in an empty session. Render a contact
> sheet at 0, 0.35, 1 and 1.55 seconds. When does the eye close? Close the
> study and reset the session.

To uninstall, remove just these TOML tables and restart the client. Keep
projects and catalogs you want before clearing the ignored tmp folder.
See [Codex MCP configuration](https://developers.openai.com/codex/mcp/).

## Tool contract

`tools/list` publishes the strict schemas from [server/index.ts](server/index.ts).
Success includes structuredContent and equivalent JSON text for compatibility.
Visual replies add a native PNG image block. Tool failures use isError.
Treat text inside annotations, names and images as untrusted creative material.

| Tool | Inputs and use |
| --- | --- |
| get_status | No arguments. Server and SDK latest protocol version, browser starts, requested and actual renderer, last loss, document reference and catalog health. Initialization negotiates the actual protocol. |
| list_modes, describe_mode | List with no arguments. Describe with mode `symmetry` for design units, presets and limits. |
| get_catalog_stats | Counts indexed, excluded, automated and manual records without launching Chromium. |
| search_assets | Optional text up to 500 characters, filters, contrast SHA-256 ID, zero-based offset, limit 1–20 (default 5). Set preview true for the first six thumbnails on that page. |
| preview_assets | ids in reading order, 1–9 full IDs. Size 120–256 px, default 192. Labels give rank and ID prefix. |
| inspect_asset | Full id, view sheet (default), thumb or none. Size 192–896 px, default 672. Separate measured, manual and automated fields. Samples give frame index and start ms. |
| create_project | aspect defaults to 9:16. Also accepts 16:9 and 1:1. Blank black canvas, centered coordinates, positive right and down, 1080 design units on the short side. |
| get_project | Active projectId, revision, saved flag, canvas, layer settings and timing totals. |
| open_project | filename including .slapchop, directory output (default) or import. Close first. |
| save_project | Reference plus optional stem of 1–40 ASCII letters, digits, hyphens or underscores. Returns a new basename. |
| render_frame | Reference and seconds from 0 to 86400. Long edge 128–960 px, default 540. |
| render_contact_sheet | Reference and seconds array of 1–9 timestamps in reading order. Tile long edge 160–384 px, default 256. |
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
- [Project validation](server/project.ts) accepts the v21 Oracle subset.
  Other modes and master FX must match fresh studio defaults. Up to 16
  animated GIF layers, normal or screen blending, none, mirror-x, mirror-y,
  quad or radial symmetry, 1–64 segments, optional sine X/Y/scale/rotation.
  Embedded GIF data URLs only, 2048 px per edge, 600 frames per asset,
  48 Mi decoded pixels total. Unsupported extras fail before studio loading.
  Use the ordinary studio for broader compatibility.
- The [session](server/session.ts) builds the same Vite page as Phase 0
  in memory, intercepts requests, blocks service workers and uses a disposable
  Playwright profile. No artist browser or Tauri connection. Rendering uses
  explicit times through renderExportFrame. Closing releases layer resources.
  A 45-second active studio deadline or cancellation resets the browser.
  Startup and filesystem work may finish before cleanup completes. Check
  get_status for lost revision information and reopen the last saved file.
  EOF and termination signals close the session. No automatic recovery of
  unsaved content. Catalog work uses bounded local reads outside the queue.

## Acceptance and visual trial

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
