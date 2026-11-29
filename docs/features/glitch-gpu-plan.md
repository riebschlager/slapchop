# GIF Glitch GPU-first implementation plan

Implements [GIF Glitch renders GPU-first](../architecture/glitch-gpu-first.md).
Starting point: the working Canvas 2D implementation in `src/modes/glitch/`
(`renderer.ts`, `corruption.ts`, `motionField.ts`, `model.ts`), used today by
both renderers.

## Goals

1. Datamosh that reads as real: sub-pixel motion warping plus
   motion-compensated residuals, so the new GIF's colour and edges bloom
   inside the frozen image before it resolves.
2. Codec-style artifacts: chroma subsampling bleed, macroblock artifacts, and
   optionally block quantization.
3. 60 fps live preview at 1080×1920 with several layers glitching at once, and
   no full-frame CPU-to-GPU upload per frame.
4. Settled layers stay animated far longer (lifting the 14-layer freeze).
5. Canvas 2D keeps working as a lesser fallback with identical layout and
   timing.

Non-goals: real codecs (WebCodecs or WASM), non-deterministic or
audio-reactive behaviour, changing the document model or project format.

## Architecture

```
            shared, pure TypeScript (unit-tested)
 ┌────────────────────────────────────────────────────────┐
 │ GlitchTimeline: clock (live/export), spawn schedule,   │
 │   layer specs, settle/bake, catch-up, asset retention  │
 │ motion analysis (worker, cached per GIF)               │
 │ block decisions: recovery thresholds, corruption ops   │
 └───────────────┬───────────────────────┬────────────────┘
                 │                       │
     GpuGlitchRenderer (Pixi)    CpuGlitchRenderer (Canvas 2D)
     shaders, render textures    today's block-copy renderer
```

Rule: anything that decides *what happens* (spawn, placement, recovery
order, artifact choice) lives in shared code and reaches the GPU as uniforms
or small data textures. Shaders only decide *how it looks*.

## Phases

Each phase ends green (`typecheck`, `lint`, `test`, `build`) and leaves the
mode working in both renderers.

### 0. Checkpoint and docs

- Commit the current Canvas 2D implementation as the baseline.
- Add the GIF Glitch exception to the renderer-parity invariant in
  `CLAUDE.md`, linking the decision record.

### 1. Extract the shared timeline

- Move clock, spawn schedule, layer lifetime, baking decisions, live
  catch-up, and asset retention out of `renderer.ts` into a pure
  `timeline.ts`. It outputs, per frame: active layers with spec, glitch
  progress, the GIF frame index, and "frame changed this step" flags.
- `renderer.ts` becomes `CpuGlitchRenderer`, consuming the timeline with no
  visual change.
- Unit-test the timeline. This logic is currently untested because it is
  tangled with canvas code: spawn cadence under live interval edits, catch-up
  cap, export restart on config change and on backward seek, asset removal,
  bake ordering.

### 2. Finer, shared motion analysis

- Raise analysis to 32×32 cells on a 128 px thumbnail with a ±8 px search,
  parabolic sub-pixel refinement, and a confidence value per cell. (The
  first draft's 64×64 cells on 256 px costs about 19M comparisons per frame
  pair, too slow even in a worker; sub-pixel refinement recovers the
  precision.)
- Run it in a worker under `src/workers/`, once per GIF, cached by `GifData`.
  It is computed asynchronously when assets load; until it is ready, layers
  glitch with zero motion.
- Motion stays computed on the CPU in both renderers. That keeps vectors
  identical across machines and avoids porting block matching to two shader
  languages.
- The CPU renderer samples it at its block size; the GPU renderer uploads it
  as an `rg` data texture per (GIF, frame).

### 3. GPU pipeline skeleton

- `src/modes/glitch/gpu/GpuGlitchRenderer.ts` owns, for each glitching layer,
  a pair of feedback render textures swapped each step, sized to the layer's
  bounds plus padding for the largest displacement (not the full frame).
  `rgba8unorm`, no float-target requirement.
- On spawn, render the current scene region into the layer's feedback
  texture: a GPU-to-GPU copy instead of today's canvas snapshot.
- Settled layers draw as plain sprites from the GIF frame textures. Register
  glitch assets in `PixiSceneRenderer.sweepTextures` (it currently keeps only
  Grid's GIFs for that branch).
- Baking renders into a baked render texture. Raise the bake cap (target 40,
  tuned in phase 7).
- `pixiRenderer.ts` uses the GPU renderer for `gif-glitch`; the glitch canvas
  texture upload is removed. Keep separate preview and export instances.
- At the end of this phase the GPU path shows the same block look through a
  passthrough shader, to prove the plumbing.

**Status: done, behind `?glitch=gpu`.** Without the flag, Pixi still uploads
the CPU renderer's canvas; the default flips once the GPU look matches or
beats it. Deviations from the plan above:

- **Format.** Feedback uses Pixi's default 8-bit unorm format: `bgra8unorm` on
  WebGPU, RGBA8 on WebGL. Pixi 8.19 hard-codes `bgra8unorm` colour targets in
  its WebGPU pipelines (`GpuStateSystem.getColorTargets`), so an
  `rgba8unorm` render texture fails validation there. It is still 8 bits per
  channel with no float target.
- **No custom shader yet.** Steps and the composite are textured-quad meshes
  through Pixi's default (passthrough) shader. A step is the CPU renderer's
  whole-block shift: it clears `back`, then draws four strips around the
  bounds plus every block from its source. That writes each pixel exactly
  once, so source-over reproduces `front` exactly where nothing moved. Pixi's
  `none` blend writes zeros, and WebGPU ignores `state.blend`, so a "replace"
  draw isn't available. Decay is a second pass. Custom GLSL and WGSL arrive
  with the phase 4 step shader.
- **Composite.** It uses the CPU renderer's per-block recovery thresholds.
  Recovered blocks sample a per-layer `clean` render texture, which holds the
  incoming frame over the bounds. Corruption artifacts (stale, smear, bleed,
  pixelate) are not drawn yet; they are phase 5.
- **Bake cap.** Unchanged at 14. Tuning stays in phase 7.
- **Shared layout.** Layer bounds, block size, motion-cell lookup, block
  shifts, and feedback padding moved into `layout.ts`, and the CPU renderer
  uses them too. Padding is one step's largest shift: reads beyond the bounds
  land on frozen scene, which never changes. It follows the current Motion
  displacement, so raising that slider mid-glitch in live preview clamps
  reads to the region. Exports restart on any config change and are
  unaffected.
- **Pixi traps.** Feedback meshes are forced through the batcher
  (`geometry.batchMode = 'batch'`). Pixi's single shared mesh shader keeps a
  bind group that dies with the last render texture it sampled, which broke
  every later mesh draw on WebGL. Each glitching layer is also its own render
  group, and decay is a separate pass, so feedback textures never batch with
  GIF frames. Pixi caches a bind group per batched texture set and tears down
  each one when a member texture is destroyed. Mixed batches made releasing a
  layer take 40–60 ms on WebGPU.

### 4. Datamosh step shader

Runs once per layer whenever its GIF frame changes. This is the P-frame
model:

```
mv       = motion(uv)                       // sub-pixel, smoothed between cells
warped   = sample(feedback, uv - mv)        // bilinear
residual = cur(uv) - sample(prev, uv - mv)  // incoming frame minus its own
                                            // motion-compensated previous frame
out      = quantize8(clamp(warped + residualGain * residual, 0, 1))
         + optional decay toward cur
```

- `cur` and `prev` are the incoming GIF's frame textures, so the residual is
  computed in-shader and never stored. That is why 8-bit storage suffices.
- Quantize to 1/255 every step so floating-point differences between GPUs
  can't compound.
- New config: **Residual** gain (0 = today's pure warp, 1 = codec-accurate),
  with defaults, `normalizeGlitch` clamping, inspector slider, and a
  round-trip test. No format version bump: missing fields normalize to
  defaults. Confirm against the `.slapchop` compatibility rule before
  merging.
- Both GLSL and WGSL sources; follow the custom-filter conventions in
  `src/renderer/filters/`.

**Status: done, behind `?glitch=gpu`.** `gpu/datamoshStep.ts` holds the
shader (WGSL and GLSL ES 3.00) and a reusable region-sized quad mesh. Decay
stays a separate pass after it, every step. Residual (`residualGain`, default
0.6) is in the model, inspector, and round-trip tests; the CPU renderer
ignores it. Notes and deviations:

- **No hardware filtering.** Every read (motion cells, feedback, `cur`, `prev`)
  is an exact texel fetch, and the shader computes the bilinear weights. The
  feedback targets keep their `nearest` sampler. Results don't depend on a
  backend's filtering precision: WebGPU and WebGL exports are bit-identical on
  the same machine (checked at residual 0.6 and 1). Other GPUs may still differ
  slightly.
- **Explicit quantization.** The shader rounds to 1/255 before writing, and
  clamps premultiplied RGB to alpha, because adding the residual can push it
  above alpha.
- **Motion data textures.** Vectors are 16-bit fixed point over
  `MAX_MOTION_FRACTION`, split across two bytes of an `rgba8unorm` texel
  (`motionPacking.ts`, unit-tested), with zero encoded exactly. The texture
  uploads with `no-premultiply-alpha`, so the bytes survive. One 32×32 texture
  per (GIF, frame), created lazily by `GlitchMotionTextures`. `pixiRenderer`
  owns it, both glitch renderers share it, it is swept with GIF frame
  textures, and it is destroyed on mode switch and `destroy()`. A 1×1 zero
  texture stands in while analysis is pending.
- **Which frame is `prev`.** `prev` is frame `f − 1` (wrapping), the frame the
  motion field measures frame `f` against, not the last frame the layer
  showed. At high GIF speeds the residual then stays consistent with the
  vectors. The timeline hooks are unchanged.
- **Off the GIF.** Motion is zero outside the rotated GIF quad, so the frozen
  scene doesn't move there, and `cur`/`prev` read as transparent. Feedback
  reads clamp to the region, as block shifts did.
- **Bind groups.** The step shader binds textures only for the duration of its
  pass and resets them to `Texture.EMPTY` afterwards. Its bind groups therefore
  never hold a `front`/`back` texture that is later destroyed. Each texture
  family has its own WGSL group, which stays within WebGPU's four groups:
  0 globals; 1 uniforms + motion; 2 feedback; 3 cur + prev.
- **Look.** At residual 0, the frozen scene now smears smoothly rather than
  shifting in blocks. From about 0.5, the incoming GIF's moving edges and
  colour bloom inside the dragged image before blocks recover. At 1, edges
  get noisy and over-bright, so the default is 0.6. The block composite was
  left as it was until phase 5.

### 5. Recovery and corruption on the GPU

- Each step, on the CPU, compute a per-layer block-state data texture
  (`cols × rows`, `rgba8`): recovery threshold, corruption kind and amount
  from `pickBlockCorruption`, and motion magnitude.
- The composite shader reads it per fragment. Recovered blocks sample the
  clean GIF; glitched blocks sample feedback with the block's artifact:
  - stale: shifted block;
  - smear: row streak, now continuous rather than drawn as a separate pass;
  - bleed: incoming chroma over feedback luma;
  - pixelate: cell quantization.
- The decisions are the CPU renderer's exact decisions, so the macroblock
  pattern matches between renderers.

**Status: done, behind `?glitch=gpu`.** Notes and deviations:

- **One shared plan.** `blockPlan.ts` (`planGlitchBlocks`) makes every
  per-block decision: clean, plain feedback, or an artifact with a parameter
  (the clamped source offset, cell count, or streak length). The CPU renderer
  now draws from it too, so the two can't drift. Its exports are
  bit-identical to phase 4 on both Pixi and Canvas 2D.
- **State texture encoding.** The texel holds decisions, not their inputs:
  (kind, streak rows above + 1, signed 16-bit param). The recovery threshold
  and motion magnitude never reach the GPU, because the plan has already
  compared them. Smear streaks are resolved on the CPU (`packBlockStates`).
  The CPU draws streaks after every block and they span whole blocks, so each
  block shows the nearest streak at or above it that reaches it, including
  over recovered blocks, as on the CPU.
- **Updated per rendered frame, not per step.** Like the CPU composite, the
  plan uses progress and tick at the composite time, so it is recomputed and
  re-uploaded in `layoutGlitching` (a few KB per layer per frame). The texture
  is recreated when the block grid changes, for example on a live Block size
  edit.
- **Composite pass.** Each glitching layer renders into a bounds-sized
  `composite` render texture through one shared shader (`gpu/compositePass.ts`).
  The scene shows it as a plain sprite in the layer's own render group. The
  phase 3 quad batches are gone. Like the step pass, it binds textures only
  while it runs (`gpu/regionPass.ts`, now shared by both passes).
- **Artifact looks.** Bleed is Canvas 2D's non-separable `color` blend in the
  shader; its backdrop is the layer's feedback rather than the composited
  canvas, which is the same wherever feedback is opaque. Pixelate samples
  each cell's centre bilinearly, as the CPU's downscale does. Smear stretches
  the streak block's top two rows. Block indices use integer arithmetic,
  because float division can put a pixel in the wrong block on some GPUs.
- **Parity check.** With the same artifacts on both renderers, the lit
  bounding boxes of glitch-in frames differ from the CPU by at most 20 px
  (247 px in phase 4). What remains is the warp moving content differently
  from block shifts.

### 6. Codec look

- Chroma subsampling: convert to YUV, take chroma from a half-resolution,
  block-aligned sample. Colour then bleeds across edges in glitched regions.
- Smooth the boundary between recovered and glitched blocks with a
  one-block-wide ring of partial residual, so recovery reads as a codec
  catching up rather than a hard tile swap.
- Stretch goal, behind a perf check: 8×8 block quantization (block mean plus a
  few low-frequency terms) for ringing. Ship it only if it holds 60 fps.

**Status: done, behind `?glitch=gpu`, without the stretch goal.** The
composite is now three passes per glitching layer per frame: the block look
(phase 5, plus the ring), a chroma grid, then a final pass that recombines
them. Notes and deviations:

- **Chroma resolution.** Chroma is stored at 4 × 4 cells per macroblock
  (`CHROMA_CELLS`), not half resolution. True 4:2:0 cells are 1–2 px at
  export sizes and don't read. Cells tile each block exactly (integer cell
  bounds) and average with alpha weighting in BT.601 YCbCr. The final pass
  keeps the look's luma and upsamples chroma bilinearly between cell centres,
  weighted by each cell's coverage, so empty cells don't pull colour to grey.
  Only glitched blocks are subsampled. Recovered and off-GIF blocks stay
  exact, so nothing pops when a layer settles. They still feed their
  neighbours' chroma, so colour bleeds across block edges.
- **Recovery ring.** `packBlockStates` marks the sides of each glitched block
  that border a block showing the recovered frame, after streaks. The look
  pass blends toward the clean frame by up to `RECOVERY_RING` (0.6) at that
  edge, fading linearly to nothing across one block. Off-GIF edge blocks got
  their own kind (`BLOCK_OUTSIDE`), which the CPU draws exactly like clean,
  so they never soften the frozen scene at a GIF's edge. The ring is a
  blend toward the clean frame rather than a motion-compensated residual.
  It reads as the edge catching up and needs no extra state.
- **8×8 quantization not attempted.** We still have no GPU-time
  measurement to gate it on (phase 7). It is left as open question 2.
- **Look.** At export sizes the ring is clearly visible: recovering regions
  grow with soft edges instead of hard tile swaps. Chroma bleed is subtle at
  the default block size (6 px cells at full resolution, 3 px at half) and
  becomes noticeable with larger blocks. If it should be stronger, lower
  `CHROMA_CELLS` to 2.
- **Cost.** Steady-state CPU-side timings are unchanged (`render` max 3 ms on
  WebGPU, 1.9 ms on WebGL in the slider-drive run), with no frame over 20 ms.
  The very first run after the change showed one 467 ms gap on WebGL that
  never recurred in later runs. That fits a cold shader compile cached by the
  OS afterwards. Phase 7 should check first-use compiles on a clean
  machine and in Tauri.

### 7. Layer lifetime and performance

- Profile 1080×1920 with 3 to 4 concurrent glitches at the default spawn
  rate. Budget: under 8 ms GPU per frame on an Apple M-series chip.
- Tune the bake cap from measurements. Consider skipping draws for layers
  fully covered by later opaque layers. Sticker GIFs are mostly transparent,
  so this may rarely apply.
- Release every render texture on settle, asset removal, mode switch,
  resize, and `destroy()`. (Implemented in phase 3 and checked by counting
  Pixi's managed render targets in the headless smoke test; keep that check.)

**Status: done, behind `?glitch=gpu`.** Measured on this Mac (Apple
M-series) in headless Chrome at 1080×1920 (the live canvas renders at design
resolution). GPU time comes from WebGPU timestamp queries around every render
pass, and from an `EXT_disjoint_timer_query_webgl2` query around each
animation frame on WebGL. The WebGL timer brackets the whole frame, idle gaps
included, so treat it as an upper bound.

| Scenario | WebGPU GPU ms, median / p95 / max | WebGL GPU ms, median / p95 / max |
|---|---|---|
| Defaults (about 1 glitching, about 11 layers) | 2.9 / 4.7 / 7.0 before | 2.2 / 4.2 / 10.1 before |
| 3–4 concurrent (glitch-in 5 s), before | 3.4 / 6.5 / 10.4 | 4.1 / 9.3 / 17.4 |
| 3–4 concurrent, after | 2.5 / 5.2 / 8.8 | 3.0 / 7.6 / 18.1 |
| 40 settled layers, 1 glitching (bake cap 40) | 3.2 / 5.5 / 7.3 | 3.7 / 7.1 / 11.5 |
| Worst: 40 layers + 4 concurrent (0.4 s spawns) | 4.2 / 6.8 / 9.9 | 5.1 / 10.5 / 16.7 |

No run dropped a frame (every frame gap is 16.7 ms). The median meets the
8 ms budget everywhere and p95 everywhere except WebGL's worst case.
Single-frame peaks, when several layers step on the same frame, can exceed it.

- **Change-driven composite.** `clean` is redrawn only when the GIF frame
  changes. The three composite passes are skipped when the packed block
  states, the feedback version, and `clean`'s frame all match the last
  composite. They are a pure function of those inputs, so the pixels are
  identical: exports are unchanged.
- **Block decisions at simulation steps.** `planClock` takes recovery
  progress at the start of the current step (rounded like the timeline's
  steps), not at the display time. Before this, a block recovered on almost
  every display frame and the skip never fired. Now it fires on about a
  quarter of frames: what remains is mostly GIF frame changes, which aren't
  step-aligned. Export frames sample whole steps, so CPU and GPU exports are
  bit-identical to before.
- **Per-renderer bake cap.** `GlitchTimeline` takes the cap as an option. The
  GPU uses 40 (about 0.1 ms of GPU per settled layer), and the CPU fallback
  keeps 14, because its main-thread composite grows with layer count. The
  decision record doesn't list the bake cap among the structural decisions
  the renderers share: spawns, placement, and timing stay identical.
- **Occlusion skipping not done.** The test GIFs, like most stickers, are
  cut-outs with transparency, so a later layer rarely covers an earlier one
  fully.
- **Shader warm-up not added.** The 467 ms first-run hitch from phase 6 did
  not reproduce, even with Chrome's shader caches disabled. The OS Metal
  cache likely still served it. A first launch on a clean machine is still
  unverified.
- **Leak checks** now include three aspect round trips (resize). Counts
  return to baseline after resize, mode switch, removal, and Clear on both
  backends.
- **CPU determinism fix** (separate commit). The CPU renderer's bleed
  artifact read up to half a block outside a layer's bounds in a scratch
  canvas that was cleared only inside the bounds. Exports depended on what
  earlier layers or a previous export had drawn there: two identical CPU
  exports differed in 23 of 300 frames with fast spawns, back to at least
  phase 3. The scratch canvas is now cleared in full, so out-of-bounds reads
  are transparent, as on the GPU.

### 8. Fallback UX and docs

- When `getActiveRendererName()` is `canvas2d` in GIF Glitch, the inspector
  shows: "Lite glitch: full quality needs GPU rendering." This also covers the
  mid-session GPU-failure fallback.
- README: describe both looks and that an export uses the active renderer.

**Status: done.** Notes and deviations:

- **Observable renderer status.** `getActiveRendererName()` is a plain
  module variable, and it reads as `canvas2d` while the GPU is still
  initializing. `loop.ts` now also publishes a `RendererStatus` (`pending`,
  `webgpu`, `webgl`, `canvas2d`) with a subscription, read through
  `useRendererStatus()`. The notice therefore appears on a mid-session GPU
  failure without a reload, and never flashes during startup.
- **Notice only on Canvas 2D,** as planned: forced, failed to initialize, or
  fell back mid-session. GPU sessions still on the default lite look get no
  notice. Nothing is degraded there; it is the current product default.
- **Residual shows only for the full look** (`glitchLook` in `look.ts`),
  since no other renderer uses it. Its value is still saved and normalized
  either way.
- **One switch for the default.** `isGpuGlitchEnabled()` in `look.ts` is now
  the only place that reads `?glitch=gpu`. `pixiRenderer` and the inspector
  both use it, so flipping the default is a change to that function.
- **Verified** headlessly: default (no notice, no Residual), `?glitch=gpu` on
  WebGPU and WebGL (Residual, no notice), and `?renderer=2d` with and without
  the flag (notice, no Residual). After a simulated mid-session GPU failure
  the notice appears and Residual hides.

## Default flipped (2026-11-28)

GIF Glitch now uses the GPU renderer by default on WebGPU and WebGL.
`isGpuGlitchEnabled()` reads `?glitch=lite` to keep the Canvas 2D look on a GPU
backend for comparison. `?glitch=gpu` is no longer needed. The per-phase
status notes above say "behind `?glitch=gpu`" as of when they were written.

Items still open when the default flipped:

- Run `npm run tauri dev` (WebGL) for a first launch and an export. Shader
  compilation on a clean machine is unverified (phase 6 and 7 notes).
- WebGL p95 is 10.5 ms in the worst case measured (40 layers plus 4
  concurrent glitches). If the desktop app needs headroom, try a GPU bake
  cap around 30, or cheaper chroma averaging.
- One WebGPU export hung once during phase 7 testing and never recurred.

## Verification

- **Unit:** timeline, motion analysis on synthetic shifted frames, data
  texture packing (thresholds and corruption ops), config normalization and
  round trip.
- **Headless smoke** (Playwright script from the current work): run GPU
  WebGPU, GPU `?renderer=webgl`, and `?renderer=2d`.
  - Layer placement must match across all three; compare lit-pixel bounding
    boxes of settled frames.
  - No console errors; frame gaps stay at about 16.7 ms while sliders are
    driven.
- **Export:** 5 s at Full resolution on WebGPU and WebGL. The first frame is
  empty background; the result is identical on re-export on the same machine.
- **Native:** `npm run tauri dev` (WebGL), including export.
- **Visual review:** contact sheets of glitch-ins for each phase from 4 to 6,
  compared against the current block look.

## Risks

| Risk | Mitigation |
|---|---|
| Two shader languages drift apart | Keep shaders small and single-purpose; smoke-test WebGPU and WebGL each phase |
| Cross-GPU export drift in feedback | CPU-side motion and decisions, 8-bit quantization every step; documented as small, not zero |
| GPU memory with many glitching layers | Feedback textures sized to layer bounds; release on settle; cap concurrent glitches if needed |
| Motion analysis cost on large libraries | Worker, computed once per GIF and cached; zero motion until ready |
| Hidden coupling to the Canvas 2D renderer | Phase 1 timeline extraction first, with tests, before any GPU code |

## Open questions

1. ~~Should the residual gain be a user control (proposed) or fixed?~~ A user
   control (Residual), as of phase 4.
2. Is the 8×8 quantization stretch goal worth pursuing if it costs frame rate?
3. Should the Canvas 2D fallback be frozen at today's look, or keep receiving
   cheap improvements?
