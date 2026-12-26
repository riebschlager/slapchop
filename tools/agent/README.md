# Slapchop agent tools

See [Codex skills and creative trials](SKILLS.md) and the
[GIF Paint adapter and integration tests](MCP.md#gif-paint).
Use the setup below for Phases 0–3. See [Phase 1 · GIF catalog](CATALOG.md)
for indexing, visual search, manual annotation and optional LM Studio setup.
Run `npm --prefix tools/agent test` for catalog tests with Chromium.

See [Symmetry and GIF Paint over MCP](MCP.md) for setup, Codex registration, privacy,
transaction examples, timed comparisons and animation exports. After smoke,
run `npm --prefix tools/agent run adapter-test`, `session-test`, `export-test`
and `accept` with the same npm prefix. Run acceptance again with `-- --2d`.
Append `--single-process` to browser arguments on the restricted Mac.

## Phase 0 · Oracle

This test builds a two-second Symmetry study, revises it, exports it and
reopens the saved bytes. It needs no private GIFs, model, running studio or API keys.

## Run from the repository root

Use the repository's Node 22 version or a newer Node with TypeScript stripping.
Install the root dependencies with `npm ci` on a fresh checkout. Then run

```sh
npm --prefix tools/agent ci
(cd tools/agent && npx playwright install chromium)
npm --prefix tools/agent run check
npm --prefix tools/agent run smoke
```

Append `-- --headed` to the smoke command to show the draft and play the revised
preview for three cycles per renderer. The window closes automatically. For a
restricted macOS host where Chromium reports a MachPortRendezvousServer launch
error, the tested command is

```sh
npm --prefix tools/agent run smoke -- --single-process
```

Use that reduced process isolation only with these trusted fixtures. If the
default renderer reports Canvas 2D, try headed mode on a machine with GPU
support. The test fails if the default path never reaches Pixi.

The agent package owns Playwright and its lockfile for disposable browser
processes and request interception. Vite, TypeScript and omggif come from the
root install. Removing this directory's node_modules and tmp directories
removes the local installation and results. Playwright's browser cache can be
shared by other projects.

## Review the study

Each run replaces the fixed filenames under the ignored `tools/agent/tmp/`.
Copy work you want to keep elsewhere before rerunning.

| File | Purpose |
| --- | --- |
| before.png, after.png | Same time and scale, at 0 seconds |
| sheet.png | Nine samples every 250 ms, including the endpoint to show loop closure |
| Oracle.gif | Compact 540-square preview, 40 frames at 20 fps, no duplicate endpoint |
| Oracle.slapchop | Editable square project with three embedded GIFs. Open in Slapchop via Open Project. |
| report.json | Requested and actual renderer, Chromium version, GL device string, layer settings, delays and PNG data URL hashes |
| canvas-* | Corresponding forced Canvas 2D artifacts |

The first render had 20 screen-blended plumes. Their bright overlap overwhelmed
the eye and swallowed parts of the stars. After inspecting that render we
reduced the ring to 12 narrower, normally blended rays, offset the stars by
about 15 degrees and enlarged the eye from 1.45× to 2.3×. The dark gaps now
frame the blink at one second. The smoke test replays this decision. It has no
built-in aesthetic scorer. Edit the draft and edits in smoke.ts to try another
direction.

## Execution path

1. browser.ts builds page.ts in memory with Vite. Playwright intercepts a
   synthetic loopback origin and fulfills only bundle files, including the
   GIF worker. There is no listening server, user profile, public debugging
   port or HTTP file API. The production entry never imports this package.
2. fixtures.ts prints transparent 192-square GIFs with disposal 2 in Node.
   Solar plume has eight frames at 100 or 150 ms, Tidal star has ten at 80
   or 120 ms, and Oracle has fourteen at 60–350 ms. Their periods are 1, 1
   and 2 seconds. Only authoring pages receive those source bytes.
3. The page starts the ordinary renderer loop with live ticking suspended.
   It waits for a resolved backend. Symmetry uses addLayerFromFile (including
   parseGifFile), updateLayer and stable layer IDs. Batches return compact
   descriptions without URLs or bitmaps. The private typed bridge assumes
   trusted test inputs. It does not validate arbitrary external commands or
   provide transactional editing.
4. renderExportFrame consumes the same document snapshot plus active mode
   as offline export. getExportSize selects compact dimensions. A second
   canvas lays out the sheet and exportGif runs the studio's encoder worker.
   Only the optional headed display waits for viewing time.
5. createProjectBlob shares V21 serialization with Save. The runner closes
   the browser, reads the file from disk and passes it alone to openProject
   in a new browser. It compares editable Symmetry state, delays and exact
   PNG hashes at 0, 0.35, 1, 1.55, 0 and 2 seconds. Distinct interior samples,
   a changed revision, a repeatable seek and loop closure are required.
   Both renderers run this sequence independently. IDs and save timestamps
   can vary across independent runs.

## Observations and limits

Chromium 156.0.8078.4 on this restricted Mac passed on Pixi WebGL via ANGLE
SwiftShader (software) and forced Canvas 2D. The GL device string describes
the browser even during Canvas runs. Use the backend field for the actual
Slapchop renderer. Both paths showed the same arrangement and timing with
small edge and blend differences (45.42 dB RGBA PSNR on the revised zero
frame). Only same-backend matches are asserted. Hardware acceleration,
WebGPU and headed operation remain unverified here. macOS denied the headed
browser's process registration.

For a production check, run `npm run build`, check dist for absence of
`slapchopStudy`, then open Oracle.slapchop in the built app. Verify three
layers in Symmetry, add a still and save again. This passed on both paths.
The separate agent build has no dependency on dist. Native packaging and
other modes are outside this exercise. Future adapters should own their
mode-specific preparation, editing and cleanup.
