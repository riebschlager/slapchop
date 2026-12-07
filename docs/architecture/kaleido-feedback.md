# GIF Kaleidoscope accumulates feedback per renderer, from one pure plan

- **Status:** Accepted
- **Date:** 2026-12-02
- **Scope:** GIF Kaleidoscope mode only

## Context

The feedback kaleidoscope feeds the frame's own output back into itself each
simulation step: frame N depends on frame N-1. That conflicts with the
invariant that rendering is a deterministic function of `(time, document
state)`, and it makes "GPU and Canvas 2D must agree" harder: the two renderers
accumulate the feedback field with different arithmetic (shaders with manual
bilinear texel math versus Canvas 2D's `drawImage` blending).

## Decision

GIF Kaleidoscope is a **replay session** (like GIF Paint) rendered GPU-first
(like GIF Glitch), with the same split of responsibilities:

- **One pure plan.** Every structural decision — which source stamps, where,
  at what scale and rotation, and which affine transform plus decay the
  previous output receives — is a pure function of `(config, step)` in
  `src/modes/kaleido/plan.ts`. Wedge geometry comes from
  `src/modes/kaleido/geometry.ts`, and the cell buffer size from the same
  `cellSideFor` helper, so both renderers cover the frame identically. No
  renderer derives structure from shader-side or canvas-side state.

- **Replay sessions, not closed-form math.** `KaleidoSession`
  (`src/modes/kaleido/timeline.ts`) advances fixed 30 Hz simulation steps.
  Export sessions (`live = false`) anchor step 0 at timeline 0 and reset on
  any config or frame change, so exported frames are a function of `(time,
  document state)` on every renderer. Live sessions start their clock when
  they (re)start, apply config edits to the running field, and skip ahead
  (without executing the missed steps) rather than stall after a long gap.

- **Bounded checkpoints.** Both renderers store a copy of the feedback cell
  every 150 steps (5 s), keeping at most 4. A backward seek resumes from the
  newest applicable checkpoint instead of replaying from empty, bounding the
  export cost of a nonzero start time.

- **Motion is part of the plan.** The seeded bloom, swirl, and center-orbit
  oscillators (`kaleidoOscillator` in `plan.ts`) are evaluated per step from
  `(seed, channel, step time)`, so a modulated transform is as reproducible as
  a constant one and both renderers receive identical values. Each oscillator
  completes whole cycles every period, which is what lets an export loop its
  motion.

- **The feedback runs through the fold.** The field is the whole symmetric
  mandala, not an unmirrored wedge copied at display time. Each step, every
  field pixel is folded into the unit wedge (`foldAngle` in `geometry.ts`)
  and reads the stamps and the transformed previous field there, so content
  that swirls or drifts across a wedge edge feeds into its neighbours. The
  GPU folds per pixel; Canvas 2D builds the clipped wedge and tiles it with
  `wedgeCopies`, the fold's tested inverse. Spin rotates the field only when
  it is shown.

- **Trail precision.** Round-to-nearest 8-bit storage freezes any channel
  whose per-step decay is under half a level (about 30% brightness at the
  default trail), leaving a permanent haze. The GPU field is `rgba16float`
  where Pixi can render to it (WebGL2 with `EXT_color_buffer_float`; Pixi 8's
  WebGPU pipelines always target `bgra8unorm`), and otherwise 8-bit with
  stochastic rounding seeded by pixel and step, which decays at the true
  rate on average. Checkpoints use the field's format, so a restored seek
  matches an unbroken replay.

- **Per-pixel drift is accepted.** Each renderer accumulates the feedback
  field with its own arithmetic: the GPU pass resamples through an inverse
  matrix with manual bilinear texel fetches, multiplies the trail, and
  either keeps half floats or dither-quantizes to 8 bits itself; the Canvas
  2D pass blends through `globalAlpha` and approximates (or skips) trail
  tint and desaturation. After the same
  steps from the same state, the two fields may differ by small per-pixel
  amounts and the 2D trail bands faster — the "shared semantics, different
  fidelity" contract. Structure never drifts, because it never leaves the
  pure plan.

## Consequences

- An export's look depends on the active renderer, as with GIF Glitch; the
  README documents the difference.
- Frame N is never computable without executing steps 0..N (bounded by
  checkpoints on seeks), so exports with a nonzero start time pay one
  replay from 0.
- The feedback cell lives in a square render target centered on the frame,
  sized by `cellSideFor` to cover the frame corners plus one stamp; resizing
  or changing the cell size resets the field.
- Shader output is verified by headless-browser smoke tests, not Vitest; the
  plan, geometry, session, and normalization stay unit-tested.
- Other modes are unaffected; the PixiJS/Canvas 2D parity invariant still
  applies to them.
