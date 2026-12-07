# slapchop

A local-first generative motion studio made of independent creative modes. Each
mode can use the tools and concepts that fit its workflow while sharing an
output surface (9:16, 16:9, or 1:1) and still-image, frame-sequence, video, and
live-output pipelines.

## Editions

The same codebase ships two ways. They are not feature-equivalent: the browser
edition is a short-form studio, and the desktop app adds native file access and
long, incremental exports.

- **Browser edition** — <https://riebschlager.github.io/slapchop/>. Nothing to
  install; open it and start working.
- **Desktop app** — build it yourself; see [Desktop app (Tauri)](#desktop-app-tauri).

### Your work stays on your machine

Slapchop has no backend, accounts, sign-in, cloud storage, or telemetry. Images,
GIFs, folder libraries, `.slapchop` projects, and every export are read,
rendered, and encoded inside your own browser tab. The application uploads
nothing. Apart from loading its own code, it makes network requests only if you
connect an Are.na account in the [Library](#library-arena): then it reads your
channels from Are.na's API with your token and downloads the images you choose.

### Browser edition vs. desktop app

| Capability | Browser edition | Desktop app |
| --- | --- | --- |
| All eleven creative modes | Yes | Yes |
| Rendering | WebGPU, falling back to WebGL and Canvas 2D | WebGL (what WKWebView supports reliably) |
| Image and GIF import | File picker and drag-and-drop | Native file dialogs |
| Folder libraries | Directory picker; current desktop browsers only | Native folder dialogs |
| `.slapchop` projects | Download and re-upload the file | Native dialogs, file association, double-click to open |
| PNG still export | Yes | Yes |
| Animated GIF | Yes, up to 10 seconds | Yes, up to 10 seconds |
| Frame sequences | ZIP assembled in memory | Written straight to a folder, with frame range and resume |
| MP4 / WebM | WebCodecs where the codec is supported, otherwise real-time WebM | ffmpeg sidecar, incremental, three encoder speeds |
| ProRes 4444 | No | Yes |
| Longest animation export | 10 seconds | 6 hours |
| Session persistence | None; the document is lost on refresh | Window state is restored |
| TouchDesigner Live Output | Not supported from the hosted page | Yes |

### Browser edition limits

- **Unsaved work does not survive a refresh.** There is no autosave or crash
  recovery. Closing or reloading the tab discards the current document — save a
  `.slapchop` project first.
- **Exports are assembled in memory.** Animated GIFs, frame-sequence ZIPs,
  WebCodecs video, and the self-contained `.slapchop` file are all built in the
  tab rather than streamed to disk, so a long or full-resolution job can exhaust
  it. Animation exports are capped at 10 seconds for this reason.
- **Video export depends on the browser's encoder.** Slapchop tests the exact
  codec, resolution, and frame rate before exporting. If the requested MP4
  configuration is unavailable, it says so before the export starts and delivers
  a real-time WebM recording named `.webm` — it never labels WebM as MP4.
- **Browser support.** Current Chrome and Edge are the primary targets; current
  Safari and Firefox are best-effort, using the WebGL, Canvas 2D, and
  MediaRecorder fallbacks.

**Desktop-only:** ProRes 4444, frame sequences written directly to a folder
with resume, exports longer than 10 seconds, native open/save dialogs,
`.slapchop` file association, window-state restore, and TouchDesigner Live
Output.

## Run locally

```sh
npm install
npm run dev
```

Then open http://localhost:3000. No API keys or environment variables required.

## Desktop app (Tauri)

The same codebase ships as a native Mac app with real file dialogs, a native menu
bar, `.slapchop` file association (double-click opens the app), window-state
restore, and a bundled static ffmpeg sidecar for ProRes export.

```sh
npm run tauri dev     # dev app against the Vite server
npm run tauri build   # Slapchop.app + .dmg in src-tauri/target/release/bundle/
```

Requires Rust (`rustup`) and Xcode command line tools. The ffmpeg sidecar binary
lives at `src-tauri/binaries/ffmpeg-aarch64-apple-darwin` (a static arm64 build).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite dev server on port 3000 |
| `npm run build` | Production build to `dist/` (also what Tauri packages) |
| `npm run build:pages` | Production build for the hosted edition, based at `/slapchop/` |
| `npm run typecheck` | TypeScript type check |
| `npm run lint` | ESLint over `src/` |
| `npm test` | Run the Vitest unit tests |

## Modes

Modes are peer tools, not variations of one common scene model. They do not need
feature parity, matching inspectors, or equivalent document fields. Shared code
is reserved for platform capabilities and concepts whose behavior is genuinely
the same. See [Independent creative modes](docs/architecture/mode-independence.md)
for the product decision and incremental architecture direction.

- **GIF Paint** — load a GIF folder, choose a round, flat, bristle, stipple, or
  striped brush, and drag with a mouse or trackpad. Enable **Autopaint** in the
  Inspector to generate human-like meandering arcs, light tapered flicks, loose
  lines, angular turns, or a mix. Adjust gesture duration, pauses, reach,
  variation, brush appearance, and paint lifetime (0 accumulates). Each gesture
  uses the next GIF in a seeded shuffled folder cycle, avoiding consecutive
  repeats when multiple sources are available. Autopaint appears over saved
  strokes without adding generated paths to the Stack or undo history. Brush
  controls edit autopaint while it is enabled and no saved stroke is selected;
  manual drawing still uses the manual brush. Settings rebuild the repeatable
  sequence; **New gestures** changes its seed and restarts replay. Disabling
  autopaint hides its output; **Restart replay** clears and restarts all replay.
  Autopaint settings and embedded sources save with the project; exports reproduce
  the sequence from time zero in browser and desktop. Each stamp freezes the GIF
  frame captured at that point in the gesture, including stationary holds.
  Stamp spacing sets the travel distance between stamp centers in brush widths,
  independent of drawing speed; stationary holds capture frames at 30 fps.
  Select a saved stroke in the Stack to edit its source, pattern, size, spacing,
  opacity, rotation, scatter, and image mapping; choose **New stroke** to paint
  again. New gestures always save as static paths, including while other brushes
  are active. Strokes can be hidden, deleted, reordered, and undone. **Clear all**
  removes all saved strokes while keeping the current GIF sources; undo restores
  the cleared strokes in one step. Select a saved
  path and enable **Continuously repaint this path** to activate a brush with fresh
  GIF frames: preserve drawing speed or use
  constant travel, forward/reverse/ping-pong direction, independent GIF speed,
  phase, and a delay between passes. Deactivating a brush restores its original hand-painted stamps. The first
  activation starts the shared replay timeline at zero; additional brushes join
  that timeline, reconstructing their paint up to the current time.
  Paint lifetime 0 accumulates indefinitely;
  a positive lifetime fades stamps over that many seconds. **Restart all paint
  replay** resets the preview; animation exports reconstruct from replay time 0
  with original strokes already present. Replacing a folder keeps sources used
  by saved strokes. Esc cancels an unfinished gesture. A gesture supports up to
  two minutes, 10,000 recorded points, or 50,000 design pixels of travel; start a
  new stroke to continue. Each painting supports 256 strokes and 256 sources.
  Consecutive static paths flatten into cached backgrounds in stack order. Active
  brushes retain cropped accumulation surfaces and deposit only new stamps;
  short-lived trails redraw only their live window. Matching pre-masked GIF stamp
  images share a separate 4-million-pixel cache. Its eviction
  regenerates small stamp images without rebuilding accumulated paint. Paths
  remain editable and undoable. Manual accumulating drafts retain their pixels
  and sample only new input; unchanged drafts skip raster work. Appending a static
  stroke to an unchanged top run draws only that stroke, copying the run only if
  its bounds grow. Drafts with a paint lifetime preserve exact linear fading;
  constant-speed timing still requires reconstruction when input changes.
  Retained draft compositing can slightly change translucent overlap rounding
  during drawing; saved paths and project timing are unchanged.
  Source changes invalidate only groups using that decoded source; adding an
  unused GIF keeps existing paint cached. Sampled paths and autopaint gestures
  are reused across updates. Preview reconstruction yields between batches,
  keeping the last completed painting visible with the current draft until the
  updated painting is ready. Bounded checkpoints accelerate undo and repeat
  seeks for unchanged settings. Exports use a separate paint session and finish
  every requested frame before encoding.
  Unchanged paintings skip raster work and GPU texture uploads. GPU and Canvas 2D use the same compositor, with shared Master
  FX and export support. Active brushes have no additional count limit; many
  full-stage paths can still use substantial memory. See the
  [GIF Paint benchmark](docs/architecture/paint-performance.md).
- **Symmetry canvas** — drop images/GIFs as layers; each layer has position/rotation/scale, mirror/quad/radial symmetry, blend mode, opacity, and sine/noise motion modulators.
- **Polygon tiler** — preset or hand-drawn polygons filled with a repeating image/GIF texture, mode-owned repeat patterns and Voronoi partitioning, and animatable scale, rotation, and offset. A Brush tool paints tapered, pressure-sensitive stroke shapes (pen pressure, or speed-simulated for a mouse) with editable size, taper, roughness, flat-nib angle, size breathing, and draw-on animation. An optional underpainting image (toggle and opacity in the Stack) helps trace polygons; it is saved with the project but never appears in exports or live output. Choosing a texture folder (GIF, PNG, JPEG, or WebP) gives every new shape — preset, pen, or brush — a random texture from it; the Inspector's Texture tab can shuffle or pick another from the folder, and the folder is saved with the project.
- **3D space** — textured meshes, camera depth, 3D deformation, spatial symmetry, and animated transforms.
- **GIF flythrough** — point the app at a folder of GIFs to build a seeded,
  deterministic Three.js particle field that rushes past the camera. GIFs
  retain their source aspect ratios, with camera-facing, XY, XZ, and YZ plane
  orientations plus speed, drift, spin, and scale modulation.
- **GIF Rings** — fly through an endless corridor of separate GIF rings. Each
  ring repeats one source with its original aspect ratio. Choose GIFs per ring,
  speed (including reverse), radius, spacing, size, twist, rotation, radial
  orientation, a GIF rotation offset, inverted Z stacking (so smaller inner
  rings draw on top of larger outer rings), tunnel curve, camera offsets/pitch/yaw/roll/roll speed/vanishing point/FOV (with Sine and Noise modulators for curve, camera offset, vanishing point, and camera rotation), playback speed/phase, shuffle, and depth
  fog. Animate GIF size with a Size Sweep between a from/to range at a set
  speed (Ring Spread makes the wave travel down the corridor) and/or per-GIF
  Size Noise with amplitude and period controls. Position Noise jitters each
  GIF's X/Y spot on its ring with amplitude, period (noise wavelength in world
  units), and speed controls. Folder libraries can also
  include static images. Project V7 embeds the library; V1–V6 projects remain
  readable.
- **GIF Tunnel** — wallpaper a procedurally bent, endlessly advancing low-poly
  tunnel with an ordered or seeded library of GIFs and static images. Configure
  ring detail, pane occupancy, palette/transparent gaps, UV crop, camera,
  synchronized or phase-shifted playback, fog, twist, and path modulation.
  Animate GIF pane scale with a Scale Sweep that oscillates between a
  from/to range at a set speed (Ring Spread makes the wave travel down the
  tunnel) and/or per-pane Scale Noise with amplitude and period controls.
- **GIF Grid** — stretch a folder of animated GIFs across an elastic grid. Set
  rows, columns, gutters, and margins; animate row heights and column widths
  independently with wave strength, speed, frequency, phase, direction, and a
  secondary harmonic, or choose Organic Drift for smooth seeded breathing with
  strength, speed, and spatial scale controls. Directional Wave bends shared cell
  corners with angle and direction rotation controls; Ripple spreads waves from
  a movable center, outward or inward. These patterns pin the perimeter, bound
  deformation to keep cells convex, and need at least two rows and columns.
  Deformation strength ranges from 0 to 5; high strengths are limited only as
  needed to prevent cells folding.
  Set travel and direction rotation speeds to zero to freeze deformation.
  Adjust individual row/column base sizes, GIF playback,
  per-cell playback phase, library order, and seeded shuffle. Images stretch
  to fill cells without cropping. Folder selection replaces the library;
  Add GIF files appends to it. Animated GIFs are required. All assets are
  embedded in projects, with identical layout semantics in GPU and Canvas 2D.
- **GIF Glitch** — build an ever-growing collage from a folder of animated
  GIFs that datamosh into the frame. At each spawn interval a new GIF is placed
  over the scene: the scene beneath it freezes, the incoming GIF's own frame-to-
  frame motion drags blocks of that frozen image around, and macroblocks snap
  to the clean GIF over the glitch-in duration. Glitches compound as new GIFs
  arrive on top of ones still correcting. Block corruption adds artifacts built
  from the image itself — repeated neighbour blocks, downward row smears,
  colour bleeding in from the incoming GIF, and blocks collapsed to a few flat
  cells — so empty background stays clean. Configure spawn interval, glitch-in
  duration, tile size and variation, tilt, motion displacement, block size,
  block corruption, feedback decay, recovery pattern (clustered, scattered,
  motion weighted, directional sweep), GIF speed, seeded shuffle, and
  background. The live preview applies edits to the running collage; exports
  always grow the collage from an empty frame at time 0. Animated GIFs are
  required, and sources are embedded in projects.

  GIF Glitch has two looks with the same collage, timing, recovery order, and
  artifacts. The **full** look runs on the GPU. It warps the frozen scene by
  the incoming GIF's motion with sub-pixel precision. It adds a
  motion-compensated **Residual**, so the new GIF's colour and edges bloom
  inside the frozen image. Glitched blocks get codec-style chroma bleed, and
  recovering regions grow with soft edges. Up to 40 settled GIFs keep
  animating before the oldest freeze. The **lite** look is the original
  Canvas 2D renderer. It moves whole blocks, has no Residual control, and
  keeps 14 settled GIFs animating. The full look is the default on WebGPU and
  WebGL; open `/?glitch=lite` to compare it with the lite look on the same
  backend. Canvas 2D sessions always get the lite look, whether the
  backend was forced, the GPU failed to start, or it failed mid-session. The
  inspector then shows a notice. An export uses the same renderer, and so
  the same look, as the live canvas.
- **GIF Kaleidoscope** — feed the frame back into itself to bloom a folder of
  GIFs into an endless seeded mandala. The frame's own output is transformed
  each step (zoom, swirl, drift, trail decay) and mirrored into N wedge
  segments around a center; every GIF stamped into the middle compounds into
  the kaleidoscope. Configure segment count (2–32) with optional per-segment
  mirroring, spiral twist, whole-mandala spin, a fixed center stamp or
  drifting sources that respawn at a set interval, source scale and variation,
  GIF speed, the feedback transform (bloom, swirl, drift, trail persistence,
  source opacity), seeded motion (bloom swing that can breathe between
  blooming out and imploding, swirl swing that can reverse direction, and an
  orbiting zoom center for off-axis nautilus spirals, each with its own period
  plus a shared Wander that mixes in a seeded harmonic; every oscillator
  repeats exactly each period, so an export of whole periods loops its
  motion), and the look: background, feedback tint, and trail desaturation. Seeded, deterministic replay: the live preview advances the
  running mandala and applies edits to it, while exports replay from an empty
  frame at time 0 with the same seeded sequence. Static images and animated
  GIFs are accepted, and sources are embedded in projects.

  The feedback runs through the fold: every pixel reads from the unit wedge,
  so content that swirls or drifts out of one wedge flows into its mirrored
  neighbours and the mandala recursively composes itself. Kaleidoscope has a
  GPU reference look that folds per pixel, with half-float trails under WebGL2
  (the desktop app) and dithered 8-bit trails under WebGPU, both of which fade
  dim pixels at the true trail rate. The Canvas 2D fallback has the same
  symmetry, staging, and timing but a lesser trail (8-bit banding, a faint
  residue in dim trails, possible faint seams between wedges, no per-pixel
  desaturation control). An export uses the same renderer as the live
  canvas.
- **GIF Voronoi** — divide the flat output stage into a seeded organic cell
  field and populate it from a sortable folder library of GIFs. Configure cell
  density, irregularity, animated point drift, occupancy,
  scan/radial/scattered assignment, cover crop, playback phase, gutters,
  backgrounds, and palette or transparent blanks.
- **GIF Landscape** — fly continuously over a seeded noise-displaced terrain
  grid tiled from a folder of animated GIFs. Shape mountains, ridges, plateaus,
  canyons, camera, fog, and mesh density; then build a concentric sky around a
  movable sun from GIF folders that assign one repeatable GIF to each ring.
  Sine and noise modulators animate terrain relief, flight velocity, camera,
  sun placement, ring width, and each sky folder's texture mapping.

## Library (Are.na)

The Library (the library icon in the Stack header, or **File › Library…** /
⇧⌘L on desktop) collects images into named **virtual folders** stored on this
device, and any folder destination can load one.

### Network and privacy

- Slapchop only **reads** from Are.na. It never creates, edits, or uploads
  anything to your account, and nothing you make in Slapchop is sent anywhere.
- Requests go directly from the app to `api.are.na` (channels and blocks) and
  to Are.na's image CDN (thumbnails and the original files you import). There
  is no Slapchop server or proxy in between.
- Pages load only when you ask for them. Are.na's free tier allows 120 reads a
  minute, and **Select all on channel** paces itself to stay within it.

### Connect a token

1. Sign in to Are.na and open
   <https://www.are.na/settings/personal-access-tokens>.
2. Create a personal access token and copy it.
3. In Slapchop, open Settings (from the Library, or ⌘, on desktop) and paste
   the token under **Integrations › Are.na**.
4. Choose **Connect**. Slapchop checks the token with Are.na and shows
   `@your-slug · tier` before it keeps the token.

By default the token is held in memory only, until Slapchop closes or the tab
is reloaded. Turn on **Remember on this device** to keep it:

| Platform | Where a remembered token lives |
| --- | --- |
| Browser | This site's `localStorage`. Any script running on the same origin can read it. Clearing the site's data removes it. |
| Desktop app | The app's own WebView `localStorage`, readable by scripts running in Slapchop. It is not stored in the macOS Keychain. |

**Forget token** removes both the in-memory and the remembered copy. Tokens are
never written to project files, undo history, logs, or error messages.

### Browse, select, and import

- **Browse.** My channels, or any channel by URL or slug, including channels of
  channels (`gifnation › textural-gifs`). Load more pages with **Load more**.
  Search appears only for Premium accounts.
- **GIF thumbnails.** On GIF channels Are.na serves the full original file as
  every thumbnail size (often several MB), so those tiles show a placeholder.
  Hovering or focusing a tile loads its animated original, after which the tile
  keeps a still of it for the rest of the session; **Load previews** turns
  animated previews on for the whole channel.
- **Select and import.** Click, Shift-click for a range, or use the arrow keys
  and Space. The selection carries across channels. **Select all on channel**
  asks first above 200 blocks and can be cancelled. **Add to folder** downloads
  the original files (GIF, PNG, JPEG or WebP, up to 20 MiB and 2048 px per
  side), stores each once, and lists any failures with Retry. Cancelling an
  import adds nothing.
- **Folders.** Rename, reorder (drag, or Space and the arrow keys on the
  handle), remove items, or delete a folder. Each item links back to its Are.na
  block and original source. Storage used is shown per folder and in total.

### Load a folder into a mode

The library button beside each folder control (texture folder, Flythrough,
Tunnel, Rings, Voronoi, Landscape terrain and sky, Grid, Glitch, Kaleido,
Paint) lists your
folders with how many items that destination can use. Tunnel, Rings, Voronoi
and Paint offer Add or Replace; the other destinations replace, and a selected
Landscape sky folder is replaced from the Inspector.

Items a mode can't use are skipped and counted (for example, static images in
a mode that needs animated GIFs), and a folder with nothing usable leaves the
current sources alone. The summary reports what the mode actually kept, so a
GIF that fails to decode shows as "couldn't be decoded" instead of "loaded".

### Library storage

Library folders and their cached images stay on this device. They are never
part of `.slapchop` projects or undo history.

| Platform | Where library data lives |
| --- | --- |
| Browser | IndexedDB for this origin (for example `http://localhost:3000`), per browser profile. Slapchop asks the browser to keep it persistent when you create your first folder, but the browser may decline. Clearing the site's data, or storage pressure on a non-persistent origin, deletes it. |
| Desktop app | The app's own WKWebView IndexedDB, kept per app and separate from any browser. It survives app restarts and updates. |

Deleting a folder also deletes cached images that no other folder uses. Images
already loaded into the open document are unaffected.

Saved projects are self-contained: they embed the images a mode loaded, so a
project opens without the Library, a token, or a network connection, and
deleting a folder or clearing site data never breaks a saved project.

## Interface theme

The interface is one dark graphite studio across every mode, driven by semantic
color tokens defined in `src/index.css` rather than by Tailwind hue families.
Neutral graphite carries structure and typographic hierarchy, green means
interaction — selection, checked state, sliders, progress, focus, and live or
successful status — and magenta is a small secondary accent reserved for Master
FX. Amber marks warnings and the drawing/origin handles; red marks errors and
destructive actions. Modes are distinguished by their names, icons, controls,
and output, not by their own interface colors.

The theme covers application chrome only. Colors saved in `.slapchop` projects,
creative palette presets, renderer materials, and exported pixels are outside
it, as is the red/green/blue X/Y/Z axis convention in the 3D gizmo. See
`docs/architecture/ui-color-system.md` for the palette and its rules.

## Inspector controls

Control groups have clickable, keyboard-accessible headers to fold or unfold
settings. **Expand all** and **Collapse all** stay at the top of each toolbar;
the Inspector actions include nested motion controls, Master FX modules, and
Output. Groups can stay open independently, and each mode remembers its layout
while you switch selections or tabs during the session. Folding controls does
not disable effects, change the document, or add an undo step.

Slider readouts can be clicked to enter an exact numeric value. Rate controls
such as motion, GIF playback, deformation, and animated effects use a
slow-focused logarithmic track with a distinct zero stop and values down to
`0.001`, while retaining their full upper range.

Texture mapping editors include rotation and Repeat, Mirror, Mirror X, and
Mirror Y tiling. These controls are available for polygon fills, 3D mesh UVs,
tunnel panes, GIF Voronoi cells, landscape terrain, and each landscape sky
folder. Meshes, tunnel panes, and terrain also offer Clamp to Edge. Tunnel UV
Scale and Voronoi Cover Zoom can go below 1 to reveal multiple tiles.
Texture settings are saved in `.slapchop` projects; older projects keep their
existing mapping defaults.

Projects now save as format version 12, which embeds GIF Paint sources, frozen
painting paths, and replay controls. Versions 1–11 still open with their existing
motion. Projects configured with autopaint use GIF Paint payload version 2 inside
V12; current builds read payload versions 1 and 2. Earlier builds reject the
unsupported paint payload rather than silently dropping autopaint. Projects
without autopaint settings continue to save paint payload version 1.
Existing V12 replay flags, source timing, accumulation, and linear fading
remain unchanged; no format migration is required. Moving paths now honor saved
spacing, so existing V12 strokes may render with fewer overlapping stamps. Pre-masked stamp caching refines
brush-edge antialiasing, so edge pixels may differ slightly from the initial V12
renderer. Older builds refuse version 12 files rather than discard paint content.

Format version 13 adds GIF Tunnel scale animation (Scale Sweep and Scale Noise)
and GIF Rings size animation (Size Sweep and Size Noise) plus a GIF rotation
offset. It is otherwise identical to V12; older builds refuse V13 files rather
than silently render without them.

Format version 14 adds GIF Rings Position Noise. It is otherwise identical to
V13; older builds refuse V14 files rather than silently render without it.
V12–V15 files restore the polygon underpainting and texture folder.

Format version 15 adds the canvas aspect. It is otherwise identical to V14;
files from V1–V14 open in the original 9:16 portrait frame, and older builds
refuse V15 files rather than render a landscape or square document into the
portrait frame.

Format version 16 adds the GIF Glitch library and settings. It is otherwise
identical to V15; earlier files open with an empty glitch library and default
settings, and older builds refuse V16 files.

Format version 17 adds GIF Rings' Z stacking inversion. It is otherwise
identical to V16; earlier files open with standard far-to-near stacking, and
older builds refuse V17 files rather than silently dropping the flag.

Format version 18 adds GIF Rings' animated tunnel curve, camera offset,
vanishing point, and camera rotation modulators plus continuous Roll Speed. It
is otherwise identical to V17; earlier files open with those animations
disabled, and older builds refuse V18 files rather than silently dropping them.

Format version 19 adds the GIF Kaleidoscope library and settings. It is
otherwise identical to V18; earlier files open with an empty kaleidoscope
library and default settings, and older builds refuse V19 files rather than
silently dropping them.

Format version 20 adds GIF Kaleidoscope's seeded motion oscillators (bloom
swing, swirl swing, center orbit, their periods, and Wander). It is otherwise
identical to V19; earlier files open with motion off, and older builds refuse
V20 files rather than silently dropping it.

Projects also record the mode that was active when saved, and opening one
switches to that mode. The field is optional: files saved before it existed
open in whichever mode is current, and earlier V15 builds ignore it.

Modes may opt into shared output effects. The current **Master FX & Shader
pipeline** includes chromatic aberration (RGB split), duotone/gradient mapping,
CRT scanlines, film grain, bloom/glow, color grading, and a smudge displacement
that drags the frame through a coarse, low-bit-depth, time-stuttered vector map,
with motion modulation and one-click aesthetic presets.

## Rendering

Rendering runs on the GPU via PixiJS v8. The browser prefers WebGPU; the desktop app
runs on WebGL, which is the backend WKWebView supports reliably. The Canvas 2D
renderer is kept as a fallback and as a reference implementation. Two URL flags force
a backend for comparison: `?renderer=2d` for Canvas 2D, and `?renderer=webgl` to
reproduce the desktop app's GPU path in a browser. Exports always use the same
renderer as the live canvas.

GIF Glitch renders GPU-first, with Canvas 2D as a lesser fallback, rather than
keeping the two renderers pixel-aligned; see
[the decision record](docs/architecture/glitch-gpu-first.md). `?glitch=lite` keeps
its Canvas 2D look on a GPU backend for comparison.

GIF Paint also has an opt-in retained GPU **autopaint prototype**: open
`/?paint=gpu` (WebGPU preference) or `/?paint=gpu&renderer=webgl`. It batches
stamps into persistent GPU textures while saved paint and drafts keep their
reference compositors. Exact linear trails retain their timing; small alpha and
sampling differences from Canvas are expected. Preview and export use separate
sessions of the selected backend. The default remains the reference compositor;
`?renderer=2d` always uses Canvas. See the
[prototype measurements and compatibility limits](docs/architecture/paint-performance.md#october-26-2026-recommendation-3-retained-gpu-prototype).


## Canvas aspect

Choose **9:16** (1080×1920, the default), **16:9** (1920×1080), or **1:1**
(1080×1080) from the Output section of the Inspector. The aspect is saved with
the project and is part of undo history. Switching keeps every mode's content at
the same scale around the center of the frame: the frame widens, narrows, or
crops, and switching back restores the original framing exactly. Modes that fill
the frame (GIF Grid, GIF Glitch, autopaint, GIF Voronoi) re-lay out to the new frame; 3D
Space keeps world units at design-pixel scale; scene cameras (GIF Flythrough,
GIF Tunnel, GIF Landscape) keep their vertical field of view and show more or
less to the sides. The aspect is locked while an export or live-output stream is
running.

## Exports

Export resolutions are Full, HD (2/3), and Compact (1/2) of the canvas aspect's
design size, for example 1920×1080, 1280×720, and 960×540 for 16:9.

Animation exports are frame-exact and deterministic: every frame is rendered at its
exact timestamp and encoded with WebCodecs in the browser or streamed through ffmpeg
in the desktop app, so offline exports never drop frames.

- **MP4 (H.264)** — the default; plays in QuickTime and uploads anywhere
- **WebM (VP9)**
- **ProRes 4444** *(desktop app only)* — frame-exact raw RGBA streamed through
  the bundled ffmpeg sidecar (`prores_ks`, alpha-capable) for VJ/editing pipelines
- **Animated GIF** — quantized and encoded off-thread via gifenc
- **Frame sequences** — PNG or JPEG files written incrementally to a selected
  folder in the desktop app, with frame-range and resume support; browsers use ZIP

Desktop MP4, WebM, and ProRes exports stream rendered frames directly through the
bundled ffmpeg sidecar as raw RGBA and write video incrementally, so their memory
use does not grow with duration. They also offer three encoder speeds — Fast,
Balanced, and Quality — which change encoder settings only; resolution, frame
rate, effects, and frame-exact timing are identical at every speed. Quality is
the default. Fast uses VideoToolbox hardware encoding where available, falling
back to software and saying so. Desktop exports accept a start time and durations up to six
hours per job. The desktop app pauses its live preview by default while rendering
animation frames, then resumes from the same playback time; an active TouchDesigner
Live Output stream keeps the preview running. Animated GIF and browser exports
retain the short-form limit.

Browser exports are assembled in memory and capped at 10 seconds. When WebCodecs
is missing, or cannot encode the requested codec at the chosen resolution and
frame rate, Slapchop says so in the export dialog before you start and falls
back to a real-time MediaRecorder WebM capture, named and typed as WebM.

## TouchDesigner live output (WebRTC)

Slapchop can stream its live canvas (at its full design resolution) directly to TouchDesigner without
rendering a second export frame. The sender uses the browser's WebRTC stack and
TouchDesigner's built-in Signaling API; no cloud service or Slapchop backend is
required.

This needs the desktop app or a local `http://` build. TouchDesigner's signaling
server speaks plaintext `ws://`, and browsers refuse an insecure WebSocket from
an HTTPS page, so the hosted edition disables Live Output and explains why.

### TouchDesigner setup

TouchDesigner 2022.21000 or newer is required for the palette WebRTC components.

1. From **Palette → WebRTC**, add `signalingServer`, `signalingClient`, and
   `webRTC` COMPs.
2. On `signalingServer`, leave Port at `9980` and turn **Active** on.
3. On `signalingClient`, set Host to `ws://127.0.0.1`, Port to `9980`, turn
   **Forward to Subscribers** on, and then turn **Active** on.
4. Set the `webRTC` COMP's **Signaling Client** parameter to the nearby
   `signalingClient` COMP. This subscribes it to incoming Offer, Answer, and ICE
   messages.
5. In Slapchop, open **Live Output**, keep the default
   `ws://127.0.0.1:9980`, click **Find Receivers**, choose the TouchDesigner
   client, and click **Start Stream**.
6. Add a **Video Stream In TOP**, set Mode to **WebRTC**, reference the WebRTC
   DAT used inside the `webRTC` COMP, and choose the newly-created connection
   and video track. Put a **Null TOP** after it as the stable texture output for
   the rest of the network.

Start at 30 fps. TouchDesigner's WebRTC path uses software video encoding and
decoding, so 60 fps can be expensive. WebRTC video does not carry Slapchop's
alpha channel. Stopping or disconnecting Live Output closes the peer connection,
media tracks, and signaling socket; closing the modal alone leaves the stream
running.

Slapchop asks the WebRTC encoder to preserve the native design resolution,
using a 12 Mbps ceiling at 30 fps and 24 Mbps at 60 fps. The Live Output panel
shows the actual encoded resolution, frame rate, send rate, and any bandwidth or
CPU quality limit reported by the browser. These settings favor resolution over
frame rate, but WebRTC may still drop frames or reduce quality if the software
encoder cannot keep up. In the Video Stream In TOP, use **Output Resolution: Use
Input** and disable **Use Global Res Multiplier** to avoid additional receiver-side
scaling.

## Standalone TouchDesigner animations

[GIF Rings v2](tools/touchdesigner/gif_rings_v2.py) and
[GIF Tunnel v2](tools/touchdesigner/gif_tunnel_v2.py) build standalone TouchDesigner
components from a Text DAT. Each supports a GIF/image folder, an ordered list of
live TOPs, or a BASE/COMP publishing `tex_*` TOPs. Live textures remain on the GPU;
the upstream networks control their playback. The original `gif_rings.py` and
`gif_tunnel.py` scripts remain available unchanged, and v2 builds separate COMPs.
See the [TouchDesigner setup and validation guide](tools/touchdesigner/README.md).
