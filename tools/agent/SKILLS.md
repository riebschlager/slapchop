# Slapchop creative skills for Codex

Use a trusted checkout with the [local MCP server](MCP.md#register-with-codex)
registered and a [searchable catalog](CATALOG.md). Check `get_status` for
searchable assets and `describe_mode` for the chosen mode. The demo library works
for technical checks. Use the artist's configured library for the creative
trial. Images and annotations returned to Codex can enter model context.

## Install

From the repository root on macOS or Linux, link the packages into the
same Codex home used by the client. This leaves existing entries untouched.
Inspect any skipped target before relying on it.

```sh
dest="${CODEX_HOME:-$HOME/.codex}/skills"
mkdir -p "$dest"
for name in slapchop-compose slapchop-symmetry slapchop-paint slapchop-visual-review; do
  if [ -e "$dest/$name" ] || [ -L "$dest/$name" ]; then
    echo "Already present: $dest/$name"
  else
    ln -s "$PWD/skills/$name" "$dest/$name"
  fi
done
```

Restart Codex and check the skill picker in a new conversation.

- [Compose](../../skills/slapchop-compose/SKILL.md) handles briefs, search,
  studies, session management, file delivery and artist revisions.
- [Symmetry](../../skills/slapchop-symmetry/SKILL.md) guides spatial and
  motion decisions using live capabilities.
- [Paint](../../skills/slapchop-paint/SKILL.md) guides source sampling, gesture,
  mark density, replay and seeded Autopaint.
- [Visual review](../../skills/slapchop-visual-review/SKILL.md) guides
  comparisons, critique, revision and seam inspection.

## Update and validate

Update the trusted checkout in place and restart Codex. The links track
the repository, including local edits. Reinstall if moving the checkout.
To check the installed packages with the bundled skill-creator validator,
use Python with PyYAML available (or replace `python3` with
`uv run --no-project --with pyyaml python`).

```sh
dest="${CODEX_HOME:-$HOME/.codex}/skills"
for name in slapchop-compose slapchop-symmetry slapchop-paint slapchop-visual-review; do
  python3 "$dest/.system/skill-creator/scripts/quick_validate.py" "$dest/$name"
done
```

## Remove

From the same repository root, remove only links pointing here. Restart
Codex. Server registration, catalogs and artwork are independent.

```sh
dest="${CODEX_HOME:-$HOME/.codex}/skills"
for name in slapchop-compose slapchop-symmetry slapchop-paint slapchop-visual-review; do
  if [ "$(readlink "$dest/$name")" = "$PWD/skills/$name" ]; then
    unlink "$dest/$name"
  fi
done
```

## Independent creative trial

Save work before restarting the client to start a new stdio server process.
Use a fresh conversation with the installed skills and server only. Verify
an empty `list_projects` and zero browser starts at initial `get_status`.
A reset in an old process does not establish independence. Paste this prompt.

```text
Use $slapchop-compose, $slapchop-symmetry and $slapchop-visual-review with only the fresh Slapchop MCP session and its configured catalog. Work independently without prior chats, repo notes or previous projects.

Make me something that feels like a religious experience on the internet in 1997. Devotional, ridiculous, hypnotic and slightly unsettling. Explore three different approaches. Give me an eight-second portrait loop and show me why you chose the winner.

Show three labeled studies at matched times and scale. Preserve the drafts, make a targeted revision to the strongest study and show the before and after. Deliver a refined preview, a self-contained editable .slapchop winner and an eight-second 9:16 WebM from the same revision. Include exact filenames, a concise visual rationale and what you verified about the loop.
```

## Artist handoff

1. Check the three studies, matched comparison, revision evidence, refined
   preview, rationale and playable eight-second portrait video. Record the
   actual filenames and any playback limitations.
2. Open the winner in the regular studio without its source folder. Change
   a recognizable Symmetry layer, note the value and save a separate copy
   as `ArtistEdit.slapchop` in the configured `SLAP_IMPORT` directory.
3. Restart the client and use another fresh conversation and server. Give
   only the saved basename, location and desired change. For example,
   “Use Slapchop MCP to open ArtistEdit.slapchop from import. Keep the
   central figure as saved and soften the surrounding movement. Show a
   matched comparison and save a new editable version.”
4. Check the baseline against your edit, confirm it survives the new change
   and reopen the returned file. Record the result and evidence in the
   [Phase 4 record](../../docs/features/agent-composition-plan.md#phase-4--teach-agents-to-make-and-critique-studies).
   Close the phase only when both independent sessions and the artist edit pass.

## Fresh-session Paint trial

After installing all four links, restart Codex with a new server process.
Confirm version 0.5.0, zero browser starts, an empty project list and a
searchable catalog. A cached tool list without get_stroke needs a restart.
Use a new chat with only this prompt.

```text
Use $slapchop-compose, $slapchop-paint and $slapchop-visual-review with Slapchop MCP and its configured catalog. Work independently in GIF Paint without reading prior chats, project files or repository notes.

Make a six-second square moving painting called “The last light in the laundromat.” I want to feel something trying to keep an empty place awake. Leave room for silence. Surprise me with what the GIFs become.

Make three genuinely different studies. Explore hand-authored marks, replay and seeded Autopaint across them. Save the drafts. Show a labeled comparison at matched times and scale. Pick the strongest, identify one visible problem at a specific time, fork it and show a matched before and after. Keep the stronger version.

Deliver a timed PNG preview, an editable self-contained .slapchop and a six-second square WebM at 24 fps from the same revision. Reopen the saved winner and check matching frames. Give exact filenames, explain the visual choice and tell me how the cut feels and what you could verify.
```

Check whether the silhouettes and rhythm differ, the revision addresses a
visible weakness and the delivered surface matches the reviewed one. For
handoff, change a stroke in the studio and save as PaintEdit.slapchop in
SLAP_IMPORT. In a second fresh session ask the agent to keep the saved
strokes and revise only Autopaint. Check the preserved stroke and matched
frames. Record the evaluation separately from automated fixture results.
