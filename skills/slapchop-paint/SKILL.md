---
name: slapchop-paint
description: Compose and revise GIF Paint studies in Slapchop MCP. Use for timed strokes, brush texture, frozen GIF impressions, replay, accumulation, fading trails and seeded Autopaint.
---

# Paint with time

Call `describe_mode` with `{"mode":"gif-paint"}`. Read its defaults, limits
and example. Create with that same mode or check the open file's `appMode`.
Use **slapchop-compose** for the catalog, branches and delivery. For an
existing painting read `get_project` and review a baseline before editing.

## Decide what the brush carries

Inspect the GIF sheet. Pick a pose worth freezing and a transition worth
spreading over distance. Transparent margins can make a large brush leave
a tiny mark. Opaque edges can tile into a useful mechanical border. Try a
single round impression first. Adjust imageZoom to fill the mask. Turn
imageRotation to aim the subject and rotation to angle the nib.

A dab keeps the sampled pose. To hold one expression, use gifSpeed zero
and set sourceOffset in seconds from the inspected GIF. To unfold a blink
along a path, put the halfway pose near the bend by choosing its point time
and offset. A source event at 0.7 s lands at path time 0.5 s with offset
0.2 and gifSpeed 1. Check that spacing actually puts a dab there.

## Draw a gesture and its empty space

Sketch the space that should survive the last frame. A hooked path can cup
a quiet center. Two short strokes can imply a missing bridge. Leave room
for half the brush width and scatter. Use one point for a seal, a few timed
points for a slash, or sample a curve with smaller chords near its turn.

- Try a flat nib across the direction of travel for a band. Rotate it along
  the path for a thin incision. Dense round stamps fuse into a ribbon.
- Bristles leave broken edges. Stripes can make motion look shuttered.
  Dots let the ground show through until overlap closes the holes. Increase
  spacing before adding scatter if a figure needs to remain recognizable.
- Separate distance from rhythm. Spacing sets the footprint interval.
  Unequal point times change travel speed and source sampling. Repeat a
  coordinate later to press in place. Constant speed can erase this pause.

## Choose how the surface remembers

Saved marks are present at zero and can already be partly faded. Replay
adds paint. Reversing travel still advances the source clock. Try a quick
outward pass with a long lift, or ping-pong to make the return argue with
the outward stroke. Phase advances the pass schedule including delay.
For a trail, estimate visible length as local travel speed times lifetime.
Lifetime zero builds up indefinitely. Low opacity can still fill the frame.

Autopaint sits above the stack. Keep a seed and source order fixed while
testing one change. Arcs can enclose, flicks taper, angles catch at corners
and lines set a pulse. Duration plus pause sets the slot. Variation can
shorten the occupied part. Compare a late frame with the opening before
increasing density. Retire a source to keep it for manual marks only.
For a protected gap, take control of the path with manual strokes.

Try different structures across studies. A frozen column of successive
poses, a disappearing cursive line and a growing field of seeded fragments
make three different claims about time. A new seed alone rarely does.

## Revise without losing the drawing

Use `addSource` with the catalog hash as assetId. Use its batch ref as
`addStroke.source`. Later use source and stroke UUIDs from the project.
A stroke's assetId identifies its source slot. Replacing that slot changes
every use. To change only one path, patch its source via `setStroke`.
Read all `get_stroke` pages before replacing points. Omit points for a
brush-only revision. Patch `setAutopaint.brush` inside the operation's
`patch` object. Keep the seed for a matched test.

Use **slapchop-visual-review** on the whole surface and isolate the suspect
mark. If replay exceeds budget, widen spacing or lengthen the interval
between passes. Shorter lifetime changes the image but may cost just as
much under the conservative replay estimate.
