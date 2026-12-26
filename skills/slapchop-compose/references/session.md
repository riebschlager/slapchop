# Session and delivery

## Resume without chat history

With no active project, use `open_project` with, for example,
`{"directory":"import","filename":"ArtistEdit.slapchop"}`. Use `output` for
a server save. Use the exact basename in the designated root. If missing,
ask for the saved copy or its basename. Never silently substitute a previous
winner. Leave unrelated sessions intact and use a fresh session if needed.

Read `get_project` (no arguments). Establish aspect, stack, visibility, FX,
timings and the requested layer, stroke or generated marks. Use embedded media directly.
Render a baseline sheet at the requested duration. If unknown, choose and
disclose a review interval from the layer periods or brush passes. Export length and prior
intent cannot be inferred reliably from the project. Describe what is present
without guessing a diff. Fork before changing it. For “keep my smaller eye,
quiet the stars,” preserve the eye transform, test star opacity and compare
the blink to the saved baseline. Return a new file.

## Keep alternatives comparable

- Copy `projectId` and put the returned `revision` in `expectedRevision` for
  reference-taking calls. Refresh after edits, undo or redo. Never increment by
  hand. After an interruption or stale reference, check `get_status`,
  `list_projects` and active state before retrying.
- Create a named blank with `create_project` with the requested mode and aspect. To keep
  independent studies open together, retain this blank and use
  `duplicate_project` with a study name. This activates the copy. Use
  `switch_project` with the blank's reference before each new fork.
  For related studies fork shared material instead. Check branch capacity,
  reserving room for revision. Create and open require no active document.
- Use ordered `apply_edits` operations. For example, use `addLayer` with
  `ref`, full catalog `assetId` and a `patch`, then target that ref in
  `setLayer` in the same batch. Use returned layer UUIDs thereafter. One
  Paint batch can add a source and several strokes using its ref. Read
  **slapchop-paint** for source and path IDs. Each batch is one undo step. Fix indexed errors before resubmission.
- Save valuable drafts while active. Branches and history vanish on server
  exit. Close only your own saved branches when necessary. Never reset or
  discard someone else's work. Closing removes that comparison column.

## Deliver one reviewed revision

Switch to the chosen branch and verify its revision. Save matched sheets
with `artifact:true` while viewing the inline images. For a separate refined
preview use a timed sheet or a compact animation as requested. Use
`save_project` with a short ASCII stem such as `QuietStars` and
`export_animation` on the same reference. Record collision-safe basenames
from replies (PNG paths use `artifact`, projects and animations use
`filename`). Check reported aspect via dimensions, duration, fps and frames.

For example, an eight-second portrait video can use
`{"format":"webm","size":"hd","duration":8,"fps":24,"stem":"QuietStars"}`
plus the active reference. Expect 192 frames at 720×1280. Check the live
schema and total pixel budget before increasing resolution. If over budget,
reduce size first. Recheck the seam if fps changes. GIF defaults can surprise
you. Request WebM explicitly for VP9 video and report a codec failure if
unavailable. A GIF preview alone leaves a video request outstanding.

To verify a saved copy, finish comparisons, close the saved active project,
open its exact output basename and compare stack and matched frames on the
same backend using the fresh reference. Captured PNGs survive as artifacts
only if written to disk. Give the artist the actual output location when
known, otherwise identify the configured output directory and filenames.
