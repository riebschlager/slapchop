---
name: slapchop-visual-review
description: Critique actual Slapchop renders, select studies, verify targeted revisions and evaluate loop seams through MCP. Use for visual comparisons, quality checks and evidence for a creative choice.
---

# Review what was rendered

Inspect the pixels of a timed `render_contact_sheet` for each contender
**before revising**. Use the current projectId and expectedRevision.
Start with `duration` and `samples` for the whole interval, or supply
`seconds` for selected moments. Uniform samples omit the endpoint.
A sheet can repeatedly hit the same phase. Add off-beat samples and
specific source events such as a late title change.

View inline PNGs or open the actual saved images. If too large, reduce
tile size or split the times. If no images can be seen, report the gap
and pause visual selection. Settings and successful renders alone give
no evidence of what reads.

## Decide and test

1. Use `compare_variations` with `projects` containing current reference
   objects, common `seconds` and one `size`. Match aspect and backend.
   Map columns A–C in request order to names. Rows are times. Choose
   moments that discriminate between ideas. Keep `artifact:true` for
   a comparison the artist can revisit.
2. Name the first read, a change over time and a tradeoff against the
   brief. Locate a weakness by time, region and consequence. Check a
   detail with `render_frame` or solo with `layerId` in Symmetry, `strokeId` or
   `autopaintOnly:true` in Paint. A solo retains background and FX. Coverage, luminance,
   motion and wrap can suggest where to look. A flash can score as
   movement and an opaque rectangle can contain a tiny subject.
3. For requested revisions, activate the strongest draft, preserve it
   with `duplicate_project` and edit only the new fork. Predict what
   should become visible. Change the smallest related set of controls
   in one batch. For critique alone, report the proposed test.
4. Compare original and fork at identical timestamps and scale including
   the failure moment. Inspect the new full-interval sheet for costs
   elsewhere. Keep the stronger result and explain the evidence.

In Phase 3, radial repetition clipped the hands at the border. Mirroring
kept the gesture intact. Elsewhere the sales pitch shrank just as its last
line appeared. Reversing the scale pulse gave that line prominence. Compare
the lead-in too. A larger ending can steal space from the setup.

## Read a painting through time

Compare the opening impression, mid-pass, brush lift, return and late
surface. Inspect both sides of a slot boundary. A repeated time after
seeking backwards should restore the same image on the same backend.
Watch for holes filling in, a fading tail that cuts a gesture short or
an animated source reduced to a single repeated pose. Check a stroke solo
and the generated marks alone before blaming the source.

In the Paint fixture a dotted arc crossed the eye at 1.8 seconds. A finite
lifetime cleared the old marks, opening room for a returning stripe.
Check whether losing that buildup costs the piece its tension. Compare
a fork at the failure time with seed, palette order and aspect held still.
A matching pass or slot duration cannot certify surface recurrence. Treat a
visible reset as a cut and judge whether its rhythm serves the brief.

## Separate period math from the cut

Run `analyze_loop` for the reviewed revision and duration D. Check component
cycles and warnings, including FX. Compare time D with zero for recurrence.
Even an exact repeat can restart a GIF mid-gesture.

For export fps F inspect a sheet at [D − 1/F, 0, 1/F, D] in seconds.
Compare the last exported frame to the first and judge that step against
ordinary motion on both sides. Add D − 2/F where useful. D is diagnostic
only. For example at 24 fps over eight seconds use
`[7.9583333333,0,0.0416666667,8]`.

Check source sheets and solo around internal GIF restarts as well. A wave
crest that vanishes on every wrap will still jump after speed alignment.
Consider a different clip, a quieter role or a deliberate hard beat. Verify
any fix in context. Report residual jumps or uncertainty honestly.

If playback is available, watch the encoded result across repeats. Otherwise
state which sampled frames you inspected and that continuous playback and
encoded motion remain unverified. Never infer seamlessness from a period
flag or claim to have watched a file from export metadata.
