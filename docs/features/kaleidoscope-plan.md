# GIF Kaleidoscope — mode plan

Plan for a new creative mode: a **feedback kaleidoscope**. The frame's own
output is fed back into itself each frame, transformed, and mirrored into N
wedge segments around a center. Any GIF stamped into the center blooms into an
ever-growing mandala. This is the one visual family the app does not have yet:
self-composition.

Status: planned, not started. Follows
[independent creative modes](../architecture/mode-independence.md); the
renderer strategy follows the
[GIF Glitch GPU-first](../architecture/glitch-gpu-first.md) precedent.

## Concept and product shape

**Recommended shape: a hands-off seeded generator** (like Flythrough/Glitch),
not an interactive painting tool. The user picks a GIF library and symmetry
settings; the mode produces a deterministic, endless blooming mandala.

The main alternative — Paint-style manual stamping into the feedback field — is
a much bigger scope (gestures, undo, stack). Ship the generator first; manual
stamping can be a later feature inside the mode.

## Core creative model (mode-owned, `src/modes/kaleido/model.ts`)

- **Library**: flat GIF folder library, same embedded-asset pattern as
  Voronoi/Rings (assets embedded in the project, no local paths persisted).
- **Symmetry**: segment count (2–32), mirror-per-segment toggle, radial vs.
  spiral offset. Wedge geometry computed by a pure resolver.
- **Source staging**: which GIF plays when, where in the wedge, at what scale —
  seeded, deterministic, like Rings' per-ring assignment. Options for a fixed
  center stamp vs. drifting/re-spawning sources.
- **Feedback**: the interesting part — per-frame transform of the previous
  output: zoom (bloom in/out), rotation, drift offset, and a decay curve (how
  fast old pixels fade). Plus an input mix (new source vs. accumulated
  feedback).
- **Look**: background color, tint/exposure of the feedback trail, optional
  trail desaturation.

## Determinism: the replay-session model

True feedback means frame N depends on frame N-1, which conflicts with
"rendering is a deterministic function of `(time, document state)`" — unless
treated like GIF Paint does: **a replay session**. Rendering frame `t` = replay
from time 0 deterministically, applying the same seeded sequence of steps, with
bounded checkpoints so seeking and export do not restart from scratch every
frame. Live preview advances the session in real time; export runs its own
session and renders every requested frame in order. That keeps the contract
intact without closed-form math (which feedback does not admit).

Rule inherited from Glitch: **all structural decisions** (which GIF, when,
wedge geometry, per-frame transform values) come from pure TypeScript — never
from shader-side state — so any renderer and any machine agree structurally;
only per-pixel feedback accumulation may drift slightly between GPUs. This
deserves a short ADR alongside `glitch-gpu-first.md` since it is the same class
of decision.

## Renderers

- **GPU (PixiJS), the reference look**: ping-pong render targets. Pass 1:
  composite the current source stamp with the previous frame (sampled with the
  frame's affine transform, multiplied by decay) into one wedge. Pass 2:
  instance the wedge N-fold with mirror/rotation. WebGPU/WebGL2 float textures
  give clean long trails.
- **Canvas 2D, lesser fallback**: draw the wedge once, then `drawImage` the
  output canvas back onto itself transformed for feedback, and stamp the wedge
  N-fold. Feasible and reasonably faithful, but feedback quality (banding,
  trail precision) will be visibly lesser — same "shared semantics, different
  fidelity" contract as Glitch, and a documented exception to full parity.
- Both dispatch from `pixiRenderer.ts`/`render2d.ts` with release-on-mode-switch
  like `releaseGlitch()`.

## Touch points (the full path)

1. **Type/model**: `'gif-kaleido'` in `AppMode`; `KaleidoConfig`/`KaleidoAsset`
   live in the mode module, not `types.ts`.
2. **Store**: `kaleido` + `kaleidoAssets` state, `setKaleido` mutation, asset
   add/remove/replace/reorder — copy the Rings pattern; follow its
   history/undo behavior exactly.
3. **UI**: mode entry in StackPanel's picker; `KaleidoInspector.tsx`
   (Symmetry, Source, Feedback, Look tabs) built from `src/components/controls/`
   primitives; a minimal library row (Voronoi's asset-row pattern); optional
   canvas interaction: draggable center point, like Voronoi's ripple center.
4. **Renderers**: as above, plus Master FX opt-in (yes — Glitch/Grid opt in;
   kaleidoscope benefits from bloom/grain).
5. **Persistence**: Project **V19** with an embedded kaleido payload; V1–V18
   open with an empty library, and round-trip tests in
   `src/modes/kaleido/project.test.ts`.
6. **Export**: replay-session frame producer fed into the existing GIF/ZIP/
   video encoders unchanged — the platform should not know the mode's
   internals.
7. **Browser/Tauri**: folder picking via the existing asset-import boundary; no
   new native surface.

## Milestones

| # | Slice | Proves |
|---|---|---|
| M1 | Pure model + wedge-geometry resolver + replay/timeline, fully unit-tested | The math is deterministic and testable before any rendering |
| M2 | GPU ping-pong renderer, live preview | The look works and the feedback loop is stable |
| M3 | Canvas 2D fallback + structural-parity tests, ADR | Renderer contract holds |
| M4 | Persistence V19 + round-trip tests | Projects save/open safely |
| M5 | Inspector/library UI, Master FX, export smoke test (short duration, GPU vs `?renderer=2d`), README update | Ship-ready |

## Risks

In order:

1. **Export cost** — replay from 0 without well-placed checkpoints; mitigate
   like Paint with bounded checkpoints.
2. **Feedback banding** on 8-bit targets; mitigate with float textures on GPU,
   accept in the 2D fallback.
3. **Undo/history scope** for a generator mode; follow Rings' precedent rather
   than inventing.
