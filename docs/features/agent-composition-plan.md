# Agent composition in Slapchop

**Status** — Phases 0–5 complete. The independent Paint trial passed.
The handoff used studio automation and fresh MCP processes. Phase 6 remains deferred.
The [browser study](../../tools/agent/README.md) documents the running code,
setup, results and limitations. The [GIF catalog](../../tools/agent/CATALOG.md) runs independently. The [MCP guide](../../tools/agent/MCP.md) covers setup, validation and limitations. See the [Codex skills guide](../../tools/agent/SKILLS.md) for installation and the trial.

## What success looks like

Give an agent a brief, a folder of GIFs and an output directory. It should find material by appearance and movement, make several distinct studies, inspect its own renders, revise the strongest study and hand back an editable, self-contained `.slapchop` project with a matching preview. The artist can continue in either edition without installing the agent tools or keeping the source folder mounted.

Use this brief for the first creative trial.

> Make me something that feels like a religious experience on the internet in 1997. Devotional, ridiculous, hypnotic and slightly unsettling. Explore three different approaches. Give me an eight-second portrait loop and show me why you chose the winner.

The first technical milestone is smaller. **Find two GIFs, compose one Symmetry scene, see it, change it and reopen it.** Prove that loop before investing in a large tool catalog, additional modes or aesthetic memory.

## Design decisions

- Run an optional local TypeScript MCP server over stdio. Give it a dedicated Chromium session, headless by default with a visible debugging option. Leave the artist's running studio, browser profile, Are.na credentials and Tauri shell alone.
- Use the studio's decoder, document mutations, rendering and project format. Keep the browser bridge in a dedicated local entry point excluded from hosted and desktop builds. Serve only the agent bundle on loopback. Pass validated commands through the browser driver. Expose no HTTP filesystem API, arbitrary script tool or remote debugging endpoint.
- Keep three kinds of data separate. The catalog describes source media. A session holds drafts and revisions. The saved project contains the actual editable document and embedded assets. Review notes, prompts and search tags stay out of the project format.
- Start with Symmetry. Follow [independent creative modes](../architecture/mode-independence.md). Share discovery, project operations and output. Each mode owns its edit schema, defaults, validation and creative guidance.
- Use structured search for the first few hundred GIFs. Add embeddings only if a set of real search queries demonstrates a retrieval problem.
- Keep the standard app install unchanged. Evaluate the MCP SDK and a Chromium driver such as Playwright in an isolated `tools/agent/` package. Document browser installation, dependency rationale and lockfile ownership when adding them.

## Phase 0 — Prove the browser path

### Implementation record

The optional Playwright package uses an in-memory Vite build and an intercepted
loopback origin. No local server or open port is required. The only studio
refactor extracted `createProjectBlob` from Save. The study uses real store
mutations, timed export frames, the GIF worker and the V21 loader.

Oracle passed fresh-process reopen and exact same-backend frame checks on WebGL
(SwiftShader) and forced Canvas 2D. The visible revision, labeled sheet and
two-second preview are reproducible. The production app opened the project and
saved edits. Verify headed operation and hardware acceleration on an unrestricted
host when available. These checks can proceed independently of catalog work.

For Phase 1 reuse the isolated browser and studio decoder for bounded analysis
jobs. Keep fixture generation and the Symmetry recipe outside the catalog.
Add resource limits and per-job cleanup before processing private input. The
current bridge accepts trusted fixtures only.

### Original acceptance criteria

Build a disposable-session smoke test before designing the full protocol. Use tiny original fixtures with transparency, differing frame delays and a known repeating motion. Keep private GIFs out of Git.

1. Start the dedicated page and wait for renderer initialization. Record requested and actual backend using [the renderer loop](../../src/renderer/loop.ts). Headless Chromium may fall back to software rendering. Confirm what actually ran.
2. Pass fixture bytes to the page as local files. Decode via [gifUtils.ts](../../src/lib/gifUtils.ts), which uses browser canvases and normalizes frame delays. Place the assets in a Symmetry document using existing defaults.
3. Render at zero, a known changed frame and zero again through `renderExportFrame`. Use the same render state as offline export. Return a small PNG to the caller. Avoid UI screenshots and wall-clock waits.
4. Extract a blob-producing function from [project.ts](../../src/lib/project.ts) so the existing Save dialog and agent output share serialization. Reopen the bytes in a fresh page using the normal loader. Compare state and renders.
5. Repeat on forced Canvas 2D with `?renderer=2d` and an actual GPU backend. If the headless environment cannot supply GPU rendering, run headed for that check and record the limitation.

**Exit test** — The repeated zero frames match on the same backend, motion is visible at the expected time, and the reopened scene matches the original without the source files. Document any cross-backend blend differences. Verify the production build contains no agent entry point. If a second browser renderer would be needed, stop and revisit the bridge design.

## Phase 1 — Build the GIF catalog

### Implementation record

The isolated agent package now owns the v1 filesystem catalog. It shares the
Phase 0 browser bundle routing and studio decoder. Full SHA-256 IDs match the
studio convention. A serial scan rehashes each input, checkpoints completed
analyses and replaces the manifest atomically. Overrides live separately.
No production entry, library database, project schema or dependency changed.

Two fresh scans agreed on 52 measured records and two decoded-size exclusions
from four accessible subfolders. A warm scan decoded zero. Manual notes on
18 previews exposed how strongly filenames bias cultural queries. Retrieval
now rewards distinctive literal evidence, preserves transparency constraints
and supports a reference ID for contrasting motion and complementary hues.
Keep structured search until a larger annotated trial exposes systematic gaps.
LM Studio requests, retries and cache behavior passed with simulated responses.
Live vision quality remains open. Test a small known set before a bulk run.

The MCP adapter reads this catalog with an independently configured source
root. Search uses indexed metadata. Inspection and visual review verify
current source bytes. The original demo remains independent of live vision.

### Original storage and indexing goals

Use a configured read-only source root and a separate writable catalog directory. A versioned `manifest.json` plus cached thumbnails and time strips is enough initially. Keep relative paths in the private manifest. Expose opaque asset IDs to clients. Use the SHA-256 content identity convention in [assetRepository.ts](../../src/lib/assetRepository.ts) without coupling the scanner to browser IndexedDB.

Scan in bounded batches. Detect duplicate bytes, preserve aliases across renames, flag missing files and recheck content before use. Reuse analysis by content hash and analyzer version. Never silently substitute changed bytes. Write checkpoints and replace the manifest atomically. Report corrupt, single-frame, oversized and unsupported files individually. Limit dimensions, frame count, decoded bytes and runtime before expensive decoding. Release decoded frames after each job.

| Field group | Contents | How to obtain it |
| --- | --- | --- |
| Identity | ID, relative aliases, byte size, availability | Local scan |
| Playback | Width, height, frame count, effective frame delays, duration in ms | Studio decoder |
| Appearance | Alpha coverage, union of visible bounds, palette, luminance | Composited frames, excluding invisible RGB |
| Motion | Time-weighted frame change, activity by region, wrap change relative to normal steps | Timed samples including the boundary |
| Interpretation | Caption, subjects, action, direction, mood, era, visual style, possible uses | Vision analysis or human annotation |
| Provenance | Schema, analyzer, model and prompt versions, confidence, manual overrides | Per analysis pass |

Generate a labeled contact sheet from composited frames sampled at equal **time** intervals. Include timestamps and extra transition samples for brief events. Preview transparency against a neutral checkerboard. Distinguish low motion from a good loop. A large last-to-first change may be natural during fast movement.

### Semantic enrichment and retrieval

Start with an optional local vision adapter, with LM Studio as the first candidate. Verify image support during setup. Require schema-valid results, allow unknowns and preserve manual corrections across reruns. Keep measured fields available when the model is absent. Queue only missing or outdated annotations. Never send media to a hosted model automatically.

Filter by measured properties first, then rank captions and tags with documented weights and stable tie-breaking. Return compact paginated results with reasons for matches. Let agents request a labeled visual shortlist and inspect individual time strips. Keep inline image responses within a configurable byte budget.

**Exit test** — Index a fixture directory twice. The second run performs no new vision work. Rename, duplicate, replace, corrupt and remove files, then interrupt and resume a scan. Verify identities, overrides and errors. On a small representative subset of the artist's collection, review the top five results for several briefs, including “transparent frantic red movement” and “quiet mundane counterpoint.” Record misses and revise the vocabulary before indexing the full collection.

## Phase 2 — Connect MCP to an isolated session

### Implementation record

The optional `tools/agent/server/` package uses the official TypeScript SDK,
stdio, Zod schemas and a single lazy Chromium page. Phase 0 and the server
share launch, routing, store, renderer and serialization. The server adds a
serialized queue, revision guards, reset and interruption handling. A new
or reopened document gets a fresh UUID and the next process-local revision.
An active document must be closed before replacement.

Fifteen tools cover discovery, catalog search and visual review, blank
creation, reading, PNG rendering, saving, reopening, closing and reset.
The [acceptance client](../../tools/agent/server/accept.ts) compares Oracle
layer summaries and rendered bytes across save/open in each renderer.
Codex app-server discovery and calls returned a native image on this Mac.
The five-brief trial exposed sparse lexical coverage, especially for office
imagery. Combined search and preview now makes a first visual pass in one call.

### Boundaries and acceptance

Treat filenames, annotations and project strings as untrusted data. Resolve allowed roots at startup. Reject traversal, symlink escapes, unexpected URLs, malformed payloads and out-of-budget inputs. Disable external page requests and use an isolated browser profile. Restrict output to new files in the output root with collision-safe names. Never expose arbitrary paths, shell commands or raw store mutation. Explain that previews returned to an MCP client can enter that client's model context even when indexing is fully local.

**Exit test** — A real MCP client can discover the tools, search fixtures, see inline images and create a blank project. Test invalid IDs, out-of-root reads and writes, stale revisions, cancellation and restart. Confirm the regular studio remains usable with the server stopped.

## Phase 3 — Complete Symmetry authoring and review

### Implementation record

The [MCP guide](../../tools/agent/MCP.md) documents 24 tools, safety limits
and repeatable checks. [Symmetry editing](../../tools/agent/server/adapter.ts)
prepares a bounded v21 candidate, resolves verified local bytes and loads
it with the studio before committing. One page owns browser resources.
Branch history stores serialized project snapshots, including aspect and
Master FX as tracked in the current store. A browser interruption leaves
committed projects recoverable while the server is alive.

The three-study trial used the public stdio tools for every creative edit.
Matched sheets made two problems obvious. A radial border amputated the
hands and the sales pitch shrank on its last line. Mirroring the border
and reversing the scale pulse fixed both. The winning six-second VP9 file
decoded to 150 frames at 1080 square. Reopening its editable file reproduced
the six-sample WebGL sheet exactly. The production browser build opened
the result on both renderers. Generated fixture tests separately cover
editing, rollback, branch isolation, cancellation and export fidelity.

### Original goals

Build a mode adapter around [Layer and MotionConfig](../../src/types.ts), [the store](../../src/store.ts) and [canvas sizing](../../src/lib/canvasSize.ts). Support adding, replacing, ordering, hiding and removing layers, background, transforms, opacity, blend mode, GIF speed, mirror, quad, radial symmetry and motion modulators. Advertise only verified operations. Preserve unsupported fields on loaded projects or reject the edit clearly if preservation is impossible.

Use named references inside a batch so one call can create a complete scene. For example, after resolving two asset IDs, an illustrative `apply_edits` request is

```json
{
  "projectId": "12345678-1234-4567-8abc-123456789abc",
  "expectedRevision": 1,
  "operations": [
    { "op": "addLayer", "ref": "halo", "assetId": "asset-a" },
    { "op": "setLayer", "target": "halo", "patch": { "symmetry": "radial", "radialSegments": 8, "x": 260, "opacity": 0.65 } },
    { "op": "addLayer", "ref": "center", "assetId": "asset-b" },
    { "op": "setLayer", "target": "center", "patch": { "x": 0, "y": 0, "symmetry": "none" } }
  ]
}
```

Validate the entire batch and resolve assets before committing a single document change. On failure return the operation index, field and reason. Leave state, history and revision unchanged. Use stable layer IDs for later edits. Respect the existing undo boundaries. Keep session bookkeeping outside document history. Positions are center-origin design units. Aspect changes only reframe content.

Provide a 3×3 sheet for broad review, targeted stills for details and a short animated preview for rhythm. For a duration D and N frames, render frame i at i × D / N for i from 0 through N − 1. Inspect the final-to-first transition alongside adjacent steps and separately compare time D to time zero. Never append a duplicate endpoint. Check source GIF periods and modulation cycles before promising a seamless loop. Flag nonperiodic motion. Use existing deterministic export paths and report unsupported codecs explicitly.

**Exit test** — Run the two-GIF exercise entirely through MCP. Inspect a sheet, change one layer in response, compare before and after, save and reopen in the ordinary studio. Verify that one undo reverses a successful history-tracked batch, a failed batch changes nothing, and changing aspect preserves layer data. Test all three aspects, a static image and animated transparency, default GPU and Canvas 2D, plus a short export. Verify sampled output against the reviewed revision.

## Phase 4 — Teach agents to make and critique studies

### Implementation record

The [three repository skills](../../skills/) separate brief and session
management, Symmetry direction and visual critique. The [installation guide](../../tools/agent/SKILLS.md)
covers updates, removal, the exact trial prompt and the artist handoff.
All three passed skill-creator validation in the checkout and through local
links. Codex app-server listed all three enabled. Instructions were checked
against the 24-tool server, live Symmetry description and tool schemas.

Technical checks only. The Phase 3 stdio acceptance and VP9 export checks
passed on software WebGL and Canvas 2D with trusted fixtures in single-process
Chromium. Live MCP checks included catalog thumbnails and timed inspection,
importing Oracle, forking after sheet review, reducing star opacity, comparing
the blink at matched times and inspecting the seam. A separate Oracle portrait
fixture yielded an eight-second 720×1280 VP9 file with 192 decoded frames.
Three sampled WebGL poses matched byte for byte as a sheet after save/open.
The agent package typecheck reported TS2322 in unrelated in-progress
`server/paintSchema.ts`. No server or studio changes were needed for these skills.

**Acceptance complete.** The artist confirmed that a fresh session resumed the
edited copy, preserved the layer change and delivered a verified revision.
Keep private inputs and generated files outside version control.

- [x] Fresh conversation and new server with only installed skills and the
  opening brief plus deliverable instructions. Verify three labeled structures,
  matched comparison, preserved winner and targeted before/after revision,
  refined preview, editable project, eight-second portrait video and rationale.
- [x] Artist opens the self-contained winner, modifies a layer and saves a copy.
- [x] Another fresh conversation and server resume that copy without chat
  history, preserve the artist change and deliver a verified follow-up revision.

The 1997 internet devotion trial began with zero browser starts and no projects.
The artist approved the compositions. Welcome, Our Lady of Static and Dream
Network were saved separately and compared at 1, 3.25 and 6 seconds. In the
winning study the hands braided into a wreath and opened into rays. At 3.25
seconds the frame cut off fingertips. A fork tightened the halo and scaled the
TV with it, keeping the gesture visible at the same timestamps.

Revision 9 produced the nine-frame preview, editable winner and VP9 export.
MCP reopened the winner with identical layer data and matching sampled poses.
All seven periods aligned. Review covered both sides of the seam and individual
GIF restarts. ffprobe decoded 192 frames at 720×1280, 24 fps over 8 seconds.
Continuous playback was not reviewed.

Local output filenames in trial order

- `A_Welcome-de7c6d4a-b1ec-4813-8890-f6513193421e.slapchop`
- `B_OurLadyOfStatic-11059322-a017-41c8-93a6-1ed593410dd9.slapchop`
- `C_DreamNetwork-828bb846-1e3a-4143-bf43-5cb0f8bc7b1f.slapchop`
- `preview-3a650bc2-33eb-413f-b8a5-a999ccacd717.png` (studies)
- `preview-cadadac4-9e1e-4ed4-be4a-05fb5ab56b72.png` (revision comparison)
- `preview-eaa60c5b-60d4-4478-a13d-3806ea1fce4c.png` (refined preview)
- `OurLadyOfStatic-689279bc-1b9d-4279-b1dd-79d6069920f8.slapchop`
- `OurLadyOfStatic-d51b82a4-0ad5-41d1-971a-bac2a9b968c5.webm`

### Original goals

Start with a fresh conversation and a new server process. Teach the agent
to review one timed sheet before editing, state a specific visual defect,
fork the strongest version and compare the same timestamps after the change.
Include an example where an asset fails its budget and the simpler image
works better. Review the source cut separately from period arithmetic.
Keep the creative judgment in the agent and the tests on measurable behavior.

Write focused `SKILL.md` packages in a repository-owned skills directory with installation instructions. Start with three. Add examples from successful trials and keep live parameter bounds in `describe_mode`.

| Skill | Responsibility |
| --- | --- |
| `slapchop-compose` | Interpret the brief, search by creative role, inspect candidates, plan studies, manage drafts and hand off artifacts. |
| `slapchop-symmetry` | Teach focal hierarchy, off-center repetition, phase relationships, contrast between stillness and movement, and common failure modes. |
| `slapchop-visual-review` | Inspect actual outputs, compare alternatives, identify a specific weakness, revise and verify the result. |

For the creative trial, develop three different structures using the opening brief. Try a single icon with a restless halo, a dense tiled field interrupted by empty space, and a bilateral procession. Treat these as prompts for experimentation. Keep the first studies cheap. Compare at the same scale and times. Select one, record what was visible and why it worked, then make at least one targeted revision. Preserve earlier drafts. Stop when changes no longer improve the brief or the agreed iteration budget is reached.

Use coverage, brightness, motion and wrap metrics as diagnostic clues. Keep creative judgment with the reviewing agent and artist. If the client cannot view video, supply timed sheets and report the limits of the review.

**Exit test** — In a fresh conversation with only the installed skills and server, deliver three labeled studies, a refined preview, an editable winner, a short video and a concise visual rationale. Have the artist open the project, change a layer and request a follow-up revision. Confirm the agent can resume from the saved file without prior chat state.

## Phase 5 — GIF Paint over MCP

### Assessment and decisions

The Phase 4 Symmetry trial passed. Commit e3a7f50 prepared browser state,
offline cleanup, shared catalog resolution and partial v21 validation. The
agent typecheck failed on Paint version inference. Discovery, blank creation,
editing and loop analysis still assumed layers. The manual replay estimate
omitted Autopaint and the preview clock allowed a full day.

Keep v21 and Paint payloads 1/2. Select a mode at creation or derive it on
open. Share branch history, verified media, frame review, FX and encoding.
Dispatch edits by active mode. Paint owns ordered source slots, timed paths,
brushes and seeded gestures. Preserve retired sources for saved strokes.
Keep generated marks out of history. Bound replay from zero and distinguish
gesture cadence from recurrence of a painted surface.

### Acceptance criteria

- Discover both modes, defaults, budgets and strict operations. Preserve
  existing Symmetry calls, studio behavior and compatible saved files.
- Author distinct manual, replay and seeded studies from verified GIFs.
  Inspect paths, revise one mark and palette membership, undo and redo.
  Reject malformed or excessive work without changing the active revision.
- Through real stdio and Chromium, compare forks at matched times, repeat
  nonmonotonic seeks, cancel active work and recover the reviewed revision.
- Save and reopen editable embedded media without the catalog. Check
  decoded animation frames against reviewed times and inspect WebGL and
  Canvas 2D sheets. Document limitations and the artist handoff.
- Ship installable skills and a separate fresh-session creative trial.

### Implementation record

- MCP 0.5.0 exposes 25 tools. Existing create calls default to Symmetry.
  [Paint authoring](../../tools/agent/server/paint.ts) uses studio defaults,
  palette UUIDs, independent path and brush patches, nested Autopaint edits
  and mode-specific timing warnings. get_project includes embedded hashes,
  timing, path endpoints and counts. get_stroke pages the original points.
  Review tools can isolate a stroke or Autopaint without editing the draft.
- [Validation](../../tools/agent/server/paintSchema.ts) bounds collections,
  path geometry, timing, references and estimated manual and generated work
  over 60 seconds. See [the contract](../../tools/agent/MCP.md#gif-paint).
  The adapter validates a copy and mounts it before committing one revision.
  A shared source URL previously produced duplicate embeds during parallel
  saves. A failing serializer regression test reproduced it. Reserving the
  UUID before the read keeps three source slots backed by two GIFs.
- The [Paint suite](../../tools/agent/server/paint.checks.ts) ran through the
  SDK stdio transport with generated GIFs, headless Chromium and the trusted
  fixture single-process workaround. Both WebGL and forced Canvas 2D passed
  rollback, stale references, undo/redo, solo, comparison, nonmonotonic seeks,
  cancellation without output, recovery and fresh-server reopen without a
  catalog. Same-backend PNGs matched exactly after reopening. The production
  browser UI hid a stroke and saved a separate project on both paths. A new
  server changed Autopaint and saved again with that stroke still hidden.
- Visual inspection at 0, 0.4 and 1.8 s showed a fixed bristled zigzag,
  a fading striped return and a seeded field of dots. The dots crossed the
  eye at 1 s and remained there at 1.8 s. On the fork, a 0.8 s lifetime
  cleared the eye by 1.8 s while a stripe moved above it. The earlier
  crossing remains. Both renderers showed the same placement and timing.
  Study and revision sheets matched in RGB. The matched comparison differed
  by one channel level in one pixel. This fixture does not establish universal
  renderer parity or a seamless repeat.
- Two-second square GIF and WebM exports ran at 540 px and 10 fps. Decoded
  frames at 0, 0.2, 0.4, 1, 1.8 and 1.9 s matched the reviewed revision
  within lossy tolerances on each backend. GIF mean absolute RGB error was
  below 6/255 and VP9 mean absolute RGBA error below 1.12/255 per sample.
- Root typecheck, lint, 926 tests and build passed with the existing Vite
  chunk-size warning. Agent check, catalog, adapter, session, export and
  both Symmetry acceptance runs passed. All four skills passed the bundled
  validator. No new dependencies, project version, native changes or memory
  index. WebGPU and Tauri were not exercised.

### Independent Paint trial and handoff

The [laundromat trial](../../tools/agent/SKILLS.md#fresh-session-paint-trial)
started with MCP 0.5.0, zero browser starts, no projects and 293 searchable
GIFs. Three saved square studies were compared at 0.60, 2.42 and 4.30 s.
Coin Return made a produce spiral into a drum. Lint Weather used seeded
flicks around a distant doorway. Night Shift won because two dark washers
made the lone moving reflection feel like an effort to keep the room awake.

At 0.042 s two bright tips split the reflection. Retiming four replay
strokes on a fork kept one tip across the cut. Matched comparisons at
5.958, 0.042 and 1.85 s supported keeping the fork. The water and fire
textures still reset. Revision 9 produced the project, timed PNG and
720 × 720 VP9 export. Decoding confirmed 144 frames at 24 fps over six
seconds. The nine-sample WebGL sheet matched byte for byte after reopening.
Review covered sampled encoded frames and the cut, without continuous playback.

For a separate handoff check, Playwright hid the floor reflection (ink23)
in the production studio and saved PaintEdit. A fresh MCP process without
a catalog changed only Autopaint. All 23 stroke summaries and both sources
were preserved. Another fresh process reopened the revision with identical
Paint state and a byte-identical six-sample sheet. This exercised the file
handoff through automation. A human edit followed by a second independent
Codex conversation remains untested.

## Phase 6 — Deferred

Add optional creative memory. Index approved projects with preview, source hashes, techniques, artist feedback and explicit preferences. Keep it separate from source analysis. Allow correction, removal and a fresh start. Measure whether retrieval supports both reinterpretation and deliberate novelty.

## Delivery checklist

- Start with Phase 0 in a focused change. Record backend, fixture timing, observed differences and the smallest necessary studio refactor. Keep later milestones independently reviewable.
- Add colocated tests for pure calculations, schemas, search, edit atomicity and serialization. Add a real stdio-to-browser integration test plus negative filesystem and resource-limit cases. Keep a small original fixture set that runs without a model or private library.
- For frontend changes run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`. Run the agent package's own checks separately. Record manual GPU, fallback, save/open and short-export results. Run native checks if native code changes.
- Update the README as features land. Include setup, example MCP configuration, source and output permissions, model privacy, skill installation, supported modes, troubleshooting and an uninstall path. Keep personal paths, generated catalogs, browser profiles, media and exports out of version control.
