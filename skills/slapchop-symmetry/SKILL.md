---
name: slapchop-symmetry
description: Design or troubleshoot Slapchop Symmetry layers through MCP. Use for visual hierarchy, repeated geometry, spacing, contrast, GIF relationships and motion timing.
---

# Direct the viewer's eye

Call `describe_mode` with `{"mode":"symmetry"}` before designing edits.
Use its current operations, bounds, defaults, units and budgets. Query
`topic` for detail and check the live `apply_edits` schema for exact patches,
especially FX. Work from `get_project` for existing layers.

## Choose what should survive at thumbnail size

Identify the first read and the reward for looking longer. Try giving one
subject the strongest value contrast and a quieter neighbor the sudden
movement. Reverse those roles if surprise matters more than recognition.
When everything shouts, temporarily hide the busiest layer. Does its absence
remove a meaning or just expose a better silhouette?

Estimate footprint from source pixels times scale. Look at the *visible*
mass within transparent padding. Place it in center-origin design units.
Plan a shape for the space left over, perhaps a narrow aisle or an oppressive
slit. Check that space at maximum excursion. A portrait's narrow sides can
clip a ring long before it touches the top. Reframing retains transforms.

## Choose the relationship between copies

- **Mirror.** Use mirror-x for a left/right encounter, mirror-y for a
  reflection below. Offset across the chosen axis so the pair separates.
  Check whether the gesture points into the gap or pushes outward.
  Keep essential lettering on a separate unrepeated layer.
- **Quad.** Offset on both axes for four corners. Move one coordinate
  toward the axis to turn separate sentries into a continuous barricade.
  If the middle dies, let a subject cross one seam or leave one strong
  asymmetrical mark against the order.
- **Radial.** Position relative to the symmetry origin sets the radius.
  Copies rotate with their positions. A centered source can pile up into
  a rosette. For distinct beats, offset it and compare its tangential
  width with the space around the circumference per copy. If highlights
  fuse, reduce count, narrow the source or open the radius within frame.
  Shift the repetition origin to let a partial arc enter from outside.

A dense field can make one missing beat conspicuous. Conversely, a smiling
sun whose rays already alternate may need no second halo. Inspect the
composite before adding FX. If screen blending erases the gaps, try normal
blend or dim the supporting layer before grading the entire image.

## Choreograph the source and the transform

Watch for an event inside each GIF. Let a second action anticipate it,
answer it or deliberately ignore it. A shrinking border can pull attention
toward a blink. Synchronized copies can make a tiny twitch monumental.
Keep a stable reference if simultaneous motion makes change hard to read.

Modulation acts before repetition. Moving an offset source toward its origin
contracts a ring. Rotating the image can change its facing without moving
its center. To alternate two groups, use separate layers with equal sine
frequency and phases a half-cycle apart. This offsets transforms, not the
underlying GIF frames. Supply complete motion configs. Check scale troughs
for flips and peaks for collisions.

For a sine crest at event time t seconds and frequency f Hz, try phase
π/2 − 2πft reduced modulo 2π with positive amplitude. For k source cycles
in D seconds, try gifSpeed = k × source duration in seconds / D. Verify
the resulting pace still lets a viewer read the event. Use noise for drift
when exact closure matters less. For a tight loop prefer countable cycles
and inspect the cut with **slapchop-visual-review**.
