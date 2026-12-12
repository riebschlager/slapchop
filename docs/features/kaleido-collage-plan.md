# GIF Kaleidoscope — recognizable animated collage

**Status** — All three first-release packages implemented and verified.
Preserve the existing Slice look and saved projects. Work only in GIF Kaleidoscope.

**Visual target** — At normal playback speed, a viewer can identify two or three
different subjects and describe what each is doing. Fresh copies play in sync
around the center. Older copies travel outward, then leave fragmented, mirrored
echoes. The radial pattern should still read as a kaleidoscope.

Read the repository guide, README and package.json first. See the
[original mode plan](kaleidoscope-plan.md) for intent and the
[feedback decision](../architecture/kaleido-feedback.md) for the implemented
replay contract. Paths below are relative to `src/modes/kaleido/` unless stated.

## Why change the composition order?

With eight segments and mirroring, the source wedge is 22.5° wide. A centered
square contributes about 5% of its area. Fixed center always uses library item
zero. Drift can place a stamp entirely outside the sampled wedge. Enlarging a
centered source magnifies the fragment. Moving it farther out can help, but
fitting every source inside a wedge makes subjects tiny at high segment counts.

**Separate the number of live copies from the number of feedback wedges.**
In Hybrid, a fresh GIF can cross any seam intact. Its pixels enter the feedback
field immediately and become eligible for folding on the *next* simulation step.
Redraw every active GIF over that history each step. When a generation expires,
stop redrawing it and let its last contribution decay. Only the portion sampled
by the feedback wedge is guaranteed to influence subsequent echoes.

| Look | Prior field | Current GIFs | Delivery |
| --- | --- | --- | --- |
| Slice | Transform, decay and fold | Sample through the same wedge | Existing default |
| Hybrid | Transform, decay and fold | Composite complete radial copies afterward | First release |
| Whole | Transform and decay without folding | Composite complete radial copies afterward | Follow-up |

## First release

Expose **Stamp symmetry** with Slice and Hybrid. Keep Center and Drift unchanged
under Slice. Start Hybrid with a single placement, **Infinite Bloom**, so there
are no ambiguous combinations. Keep existing Slice settings when switching back.
Use a small set of independent controls. These values are starting points for
visual tuning, not compatibility requirements.

| Hybrid control | Suggested initial value | Behavior |
| --- | --- | --- |
| Copies | 6 (2–12) | Complete images per generation, independent of Segments and Mirror |
| Inner radius | 0.16 of design short side | Start away from the origin so copies have room |
| Orientation | Upright | Also offer Radial, with the top of the image facing outward |
| Active generations | 3 (1–4) | Limit simultaneously animated rings |
| Generation interval | 1.5 seconds | Introduce one library item per interval |
| Fit | On | Shrink oversized stamps to limit overlap while preserving aspect ratio |

Reuse Stamp size as the requested height, Drift speed for outward travel,
Seeded shuffle, GIF speed, Source opacity and the existing feedback and motion
controls where their semantics match. Keep feedback Bloom (zoom) independent
of source travel. Hide irrelevant controls such as Drift lifetime in Hybrid.
Show live copy count and feedback wedge count separately. Avoid silently changing
existing values when switching looks.

### Work package 1 — Prove the composition

- [x] Add a pure radial copy resolver in `geometry.ts` or a colocated helper.
  Start with a single stationary generation. Use center-origin design units,
  `DESIGN_SHORT_SIDE` and the current design frame. Space copies by
  `2π / copies`. Place the first on the positive x axis so it seeds the wedge.
  Apply Spiral to the ring position before calculating radial orientation.
- [x] In `plan.ts`, share asset selection, GIF phase, center, height, rotation,
  opacity and draw order across renderers. Use decoded dimensions for fit.
  Sync copies of one generation. Keep the existing Slice path reproducible.
- [x] In `gpu/KaleidoGpuRenderer.ts` draw whole copies into the existing stamp
  texture. In **both** WGSL and GLSL in `gpu/feedbackPass.ts`, keep folded
  coordinates for history and sample stamps at the original pixel for Hybrid.
  Preserve premultiplied alpha, decay, tint, desaturation and dithering.
- [x] In `render2d.ts`, build and tile the clipped history wedge first, then
  draw whole copies once with source-over on the write surface before swapping.
  Keep Slice stamps inside the clip. Neither renderer should draw live copies
  solely as a display overlay, which would lose their echoes.
- [x] Spin remains display-only. Counter-rotate Upright stamps by the display
  angle at the simulation step so subjects stay upright as their positions orbit.
  Test at nonzero Spin. Radial copies rotate with the field.
- [x] **Visual checkpoint** — Use one asymmetric animated image with identifiable
  corners, six copies, eight mirrored segments, zero Spiral and Trail at zero.
  Verify intact copies across seams on GPU and Canvas 2D. Raise Trail and enable
  Swirl to confirm the previous image folds while fresh copies stay whole.
  Validate this before building the full inspector.

### Work package 2 — Add Infinite Bloom

- [x] In `plan.ts`, derive an integer interval once with
  `max(1, round(intervalSeconds * KALEIDO_SIM_FPS))`. Use that same interval
  for generation index and birth step. Resolve only the latest N nonnegative
  generations. Start with one at step zero. Draw oldest first, newest on top.
- [x] Cycle library order by generation index. With shuffle enabled, use a
  seeded permutation per library pass to favor variety. Empty libraries draw
  no stamps. One asset repeats safely. Preserve static-image support.
- [x] For each generation, use `age = (step - birthStep) / KALEIDO_SIM_FPS`
  and `radius = innerRadius * DESIGN_SHORT_SIDE + drift * age`. Use the same
  GIF frame lookup and seeded phase on both paths. Never restart playback
  on every stamp. Retire at age N intervals. Test a short fade at retirement
  if the transition looks abrupt.
- [x] Start Fit with neighbor spacing `2 * radius * sin(π / copies)`. Cap the
  stamp diagonal to about 95% of this distance, preserving aspect ratio.
  This bounds same-ring overlap. Inspect overlap between generations separately.
  Try Stamp size 0.22, Drift 80 and slow Spin as a test composition. Tune for
  recognizable subjects, especially wide opaque GIFs. Allow intentional overlap
  with Fit off. Avoid shrinking every generation to fit the outer frame.
- [x] Bound work to 48 live copies with the proposed limits. Reuse textures and
  sprites, batch where practical, and profile the maximum case. Keep the existing
  checkpoint budget and release resources on reset, mode switch and destroy.

### Work package 3 — Integrate and ship

- [x] Define typed fields, defaults and normalization in `model.ts` as needed
  from package 1 onward. Clamp nonfinite and out-of-range input, validate enums,
  and default missing symmetry to Slice. Persist settings only, never live
  generations, render targets or checkpoints.
- [x] Use `src/store.ts`'s existing Kaleido update and history paths. Coalesce
  slider gestures. Use shared controls in `KaleidoInspector.tsx` and update
  `KaleidoLibrary.tsx` copy to explain source cycling and fixed center behavior.
- [x] In `src/lib/project.ts`, use the next project version (currently V21)
  for the new rendering semantics. Update the writer, supported versions,
  reader and fixtures together. Force older files to Slice even with stray new
  keys. Preserve V19 motion defaults and V20 motion settings. Keep embedded
  assets and their order. Confirm save/open and undo/redo.
- [x] Retain `timeline.ts`'s 30 Hz replay, live catch-up policy, deterministic
  export and checkpoint seeking. Invalidate incompatible live history when
  changing symmetry. Keep ordinary slider edits responsive. Verify switching
  aspect reframes without rewriting the composition.
- [x] Update README controls, project compatibility and the feedback decision
  to describe the new sampling order. Keep the change local to Kaleido.
  No new dependency or native API is expected.

## Release checks

- [x] Extend `model.test.ts`, `geometry.test.ts`, `plan.test.ts`,
  `parity.test.ts` and `project.test.ts` where applicable. Cover interval
  rounding over long runs, generation boundaries, order, seed repeatability,
  aspect-preserving fit, orientation, empty/single/mixed libraries and old files.
  Exercise backward seeks across a checkpoint and preserve Slice baselines.
- [x] Run focused tests first with `npm test -- src/modes/kaleido`. Before
  handoff run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build`.
- [x] Compare default GPU and `?renderer=2d` with the same seed and a library
  containing three distinct animated actions, a transparent cutout, a wide
  opaque clip and a static image. Check all frame presets. Compare positions,
  timing and layer order. Allow the documented differences in trail fidelity.
- [x] Export a short clip covering at least one retirement and the five-second
  checkpoint. Repeat from the same initial state. Check transitions, playback
  and seek behavior. Verify changing Segments alters echoes without slicing
  live subjects. Test a legacy Slice project alongside the new composition.
- [x] **Art review** — Watch at normal speed after the third generation arrives.
  Can a viewer name two different actions without pausing? Do the moving copies
  form a coherent radial pattern? Do older images visibly break into echoes?
  Record the settings, a comparison clip or frames, and any performance limits
  in the handoff. If subjects are tiny or crowded, tune copy count, radius,
  spacing and fit before adding effects.

## Release review

The shipped Hybrid defaults use six copies, three generations, 1.6 seconds
between rings, inner radius 0.13, height 0.16, Drift speed 95, Upright and Fit.
The initial larger stamps hid much of the previous ring on wide footage.
Separate size and drift values let Slice retain its original settings.
The third subject appears at 3.2 seconds and the first retires at 4.8 seconds.

Compared horses, a transparent flapping butterfly, a swimming fish, a dog
and a still across all frame presets. At normal speed the fish and butterfly
actions remain distinct as the horses dissolve into mirrored fragments.
Checked 48 live copies at 540 × 540. Fit limits same-ring overlap only.

Tested WebGPU, WebGL and Canvas 2D in Chromium. Two eight-second MP4 runs
per backend matched on all 240 raw frames within each backend. Seeking back
to 5.4 and 4.6 seconds and forward to 6.7 seconds also matched. Canvas 2D
uses a stable offline raster path and can show seams in the trail. Verified
V21 save/open, V20 Slice, undo/redo, typecheck, lint, tests and build.

## Follow-up work, in order

1. **Whole and Rings** — Bypass folding for history in Whole. Add persistent
   concentric rings with per-ring radius, copy count, speed, direction and
   source sequence. Try alternating A/B/C assignments within one ring.
2. **Motion variation** — Add tangential and seeded random orientation,
   phase spread, staggered ring angles and optional automatic spacing.
3. **Collage finish** — Compare original edges with feathered rectangles,
   ellipses, circles, diamonds and petals. Preserve source transparency.
   Evaluate a separate history mix only if Trail and Source opacity fall short.
4. **Presets** — Curate Classic, Flower Power, Family Portrait, Infinite Bloom,
   Cut & Paste, Hypnosis and Afterimage using verified settings. Keep presets
   as editable configurations and preserve the user's library.
