# slapchop

Slapchop is a local-first studio for generative motion. Each creative mode has
its own tools and concepts. The modes share three frame aspects (9:16, 16:9,
and 1:1). They also share pipelines for still images, frame sequences, video,
and live output.

## Editions

Both editions use the same codebase. The browser edition supports short-form
work. The desktop app adds native file access and long, incremental exports.

- **Browser edition.** Open the studio directly in your browser at
  <https://riebschlager.github.io/slapchop/>. It needs no installation.
- **Desktop app.** Build the app locally. See [Desktop app (Tauri)](#desktop-app-tauri).

### Your work stays on your machine

Slapchop has no backend, accounts, sign-in, cloud storage, or telemetry. The
browser edition reads, renders, and encodes everything in your browser tab.
This includes images, GIFs, folder libraries, `.slapchop` projects, and exports.
Slapchop uploads nothing.

Slapchop makes network requests to load its code. If you connect Are.na in the
[Library](#library-arena), Slapchop uses your token to read your channels
through the Are.na API. It downloads images for previews and folder imports.

### Browser edition vs. desktop app

| Capability | Browser edition | Desktop app |
| --- | --- | --- |
| All eleven creative modes | Yes | Yes |
| Rendering | WebGPU with WebGL and Canvas 2D as fallbacks | WebGL for reliable operation in WKWebView |
| Image and GIF import | File picker and drag-and-drop | Native file dialogs |
| Folder libraries | Directory picker in current desktop browsers | Native folder dialogs |
| `.slapchop` projects | Download the file to save it. Select the file to open it. | Native dialogs and file association. Double-click a file to open it. |
| PNG still export | Yes | Yes |
| Animated GIF | Up to 10 seconds | Up to 10 seconds |
| Frame sequences | ZIP archive in memory | Direct export to a folder with frame range and resume |
| MP4 / WebM | WebCodecs for supported codecs or real-time WebM | Incremental export with the ffmpeg sidecar and three encoder speeds |
| ProRes 4444 | No | Yes |
| Longest animation export | 10 seconds | 6 hours |
| Session persistence | None. A refresh discards the document. | The app restores the window state. |
| TouchDesigner Live Output | Unavailable on the hosted page | Yes |

### Browser edition limits

- **Unsaved work.** The browser edition has no autosave or crash recovery.
  If you close or reload the tab, Slapchop discards the current document.
  Save a `.slapchop` project before you close or reload the tab.
- **Memory.** The browser tab builds animated GIFs, ZIP archives of frame
  sequences, WebCodecs video, and self-contained `.slapchop` files in memory.
  The browser tab does not stream these files to disk. A long or
  full-resolution job can exhaust the available memory. The browser edition
  limits animation exports to 10 seconds for this reason.
- **Video encoder.** Slapchop tests the exact codec, resolution, and frame rate
  before export. If the requested MP4 configuration is unavailable, Slapchop
  shows a message before export. It then saves a real-time WebM recording with
  the `.webm` extension.
- **Browser support.** Current Chrome and Edge are the primary targets.
  Current Safari and Firefox have best-effort support through the WebGL,
  Canvas 2D, and MediaRecorder fallbacks.

**Desktop-only features** include ProRes 4444, direct folder export with
resume, and exports longer than 10 seconds. They also include native open and
save dialogs, `.slapchop` file association, window-state restore, and
TouchDesigner Live Output.

## Run locally

1. Install the dependencies.

   ```sh
   npm install
   ```

2. Start the Vite development server.

   ```sh
   npm run dev
   ```

3. Open <http://localhost:3000>.

You do not need API keys or environment variables.

## Desktop app (Tauri)

The same codebase builds a native Mac app with native file dialogs, a native
menu bar, and window-state restore. The app associates itself with
`.slapchop` files. Double-click a project file to open the app. The app
includes a static ffmpeg sidecar for ProRes export.

```sh
npm run tauri dev     # dev app against the Vite server
npm run tauri build   # Slapchop.app + .dmg in src-tauri/target/release/bundle/
```

The build requires Rust (`rustup`) and the Xcode command-line tools. The
static arm64 ffmpeg binary is at `src-tauri/binaries/ffmpeg-aarch64-apple-darwin`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the Vite development server on port 3000 |
| `npm run build` | Build production files in `dist/`. Tauri also packages these files. |
| `npm run build:pages` | Build the hosted edition with the base path `/slapchop/` |
| `npm run typecheck` | Check TypeScript types |
| `npm run lint` | Run ESLint on `src/` |
| `npm test` | Run the Vitest unit tests |

## Optional agent tools

The [Phase 0 browser study](tools/agent/README.md) creates, revises and
reopens an editable Symmetry animation using generated GIFs. After the
separate Playwright setup, run `npm --prefix tools/agent run smoke`.
Add `-- --headed` for visible review. Outputs go to `tools/agent/tmp/`.

The [Phase 1 GIF catalog](tools/agent/CATALOG.md) indexes a read-only
folder, generates timed previews and ranks candidates by appearance,
motion and optional annotations. Run `npm --prefix tools/agent run catalog -- demo`
after the same setup. From the repository root, run `npm run catalog:watch`
to keep the [configured library](tools/agent/CATALOG.md#automatic-updates)
indexed and tagged while you work. Use `npm run catalog:sync` for a single
index pass or `npm run catalog:enrich` to tag pending assets. macOS uses
Apple Vision locally by default. LM Studio can describe timed contact sheets
via loopback. Indexing and search work offline.
The [local MCP server](tools/agent/MCP.md) lets a client search the catalog,
edit Symmetry layers or GIF Paint sources, strokes and seeded Autopaint
in undoable batches, compare variations at matched times, check loop periods
and export GIF or WebM/VP9 animations. Both modes support Master FX.
Save self-contained v21 studies for continued editing in either studio.
The optional server uses a disposable browser and separate read-only input
and writable output directories.
After the smoke test, run `npm --prefix tools/agent run accept` to exercise
the stdio client with generated fixtures. Requested images and annotations
may enter a remote model's context. The agent tools stay outside the studio build.

For [GIF Paint](tools/agent/MCP.md#gif-paint), create with mode `gif-paint`.
Each preview replays from zero to the requested time, up to 60 seconds. Run
`npm --prefix tools/agent run paint-test` for the Paint integration suite.

[Install the four Codex skills](tools/agent/SKILLS.md) to compose Symmetry or Paint
studies from a brief, compare timed renders and revise a saved project.
The guide includes the [independent creative trial](tools/agent/SKILLS.md#independent-creative-trial)
and [Paint trial](tools/agent/SKILLS.md#fresh-session-paint-trial) with artist handoff.

## Modes

Each mode can define its own scene model, features, Inspector, and document fields.
Modes share code for platform capabilities and concepts with the same
behavior. See [Independent creative modes](docs/architecture/mode-independence.md)
for the product decision and the plan for incremental changes.

- **GIF Paint.** Load a GIF folder. Choose a round, flat, bristle, stipple, or
  striped brush. Drag with a mouse or trackpad.

  Enable **Autopaint** in the Inspector to generate gestures. Options include
  human-like meandering arcs, light tapered flicks, loose lines, angular turns,
  and a mix. Adjust gesture duration, pauses, reach, variation, brush
  appearance, and paint lifetime. A lifetime of 0 lets paint accumulate.
  Each gesture uses the next GIF in a seeded, shuffled cycle through the
  folder. The cycle avoids consecutive repeats when it has multiple sources.

  Autopaint appears over saved strokes. Its generated paths stay out of the
  Stack and undo history. When Autopaint is active and no saved stroke is
  selected, the brush controls apply to Autopaint. Manual drawing uses the
  manual brush. Changes to the settings rebuild the repeatable sequence.
  **New gestures** changes the seed and restarts replay.

  Disable **Autopaint** to hide its output. Use **Restart replay** to clear and
  restart all replay. The project stores Autopaint settings and embeds the
  sources. Browser and desktop exports reproduce the sequence from time zero.

  Each stamp freezes the GIF frame at that point in the gesture, even during
  stationary holds. Stamp spacing sets the distance between stamp centers in
  brush widths, independent of drawing speed. Stationary holds capture frames
  at 30 fps.

  Select a saved stroke in the Stack to edit it. You can edit its source,
  pattern, size, spacing, opacity, rotation, scatter, and image mapping.
  Choose **New stroke** to paint again. Slapchop saves each new manual gesture
  as a static path, even when other brushes are active. You can hide, delete,
  reorder, and undo strokes. **Clear all** removes all saved strokes and keeps
  the current GIF sources. Undo restores the cleared strokes in one step.

  Select a saved path. Enable **Continuously repaint this path** to repaint
  it with fresh GIF frames. Keep the original drawing speed or choose
  constant travel speed. Set the direction (forward, reverse, or ping-pong),
  independent GIF speed, phase, and delay between passes. Disable the brush
  to restore its original hand-painted stamps.

  The first brush activation starts the shared replay timeline at zero.
  Additional brushes join that timeline and reconstruct their paint up to the
  current time. A paint lifetime of 0 lets paint accumulate indefinitely.
  A positive lifetime fades stamps over that number of seconds.
  **Restart all paint replay** resets the preview. Animation exports
  reconstruct from replay time 0 with the original strokes in place.

  When you replace a folder, Slapchop keeps the sources that saved strokes
  use. Push Esc to cancel an unfinished gesture. A gesture supports up to two
  minutes, 10,000 recorded points, or 50,000 design pixels of travel. Start a
  new stroke to continue. Each painting supports 256 strokes and 256 sources.

  Slapchop flattens consecutive static paths into cached backgrounds in stack
  order. Active brushes keep cropped accumulation surfaces and add only new
  stamps. Short-lived trails redraw only their live window. Matching pre-masked
  GIF stamps share a separate 4-million-pixel cache. After an eviction,
  Slapchop regenerates the small stamp images without rebuilding accumulated
  paint. You can still edit and undo paths.

  Manual drafts that accumulate paint keep their pixels and sample only new
  input. Unchanged drafts skip raster work. When you add a static stroke to
  an unchanged top run, Slapchop draws only that stroke. It copies the run
  only if its bounds grow. Drafts with a paint lifetime preserve exact linear
  fading. Changes to input still require Slapchop to reconstruct
  constant-speed timing.

  Retained draft compositing can slightly change how Slapchop rounds
  translucent overlaps during drawing. Saved paths and project timing stay
  the same. A change to a source invalidates only groups that use that decoded
  source. If you add an unused GIF, the existing paint stays in the cache.
  Slapchop reuses sampled paths and Autopaint gestures across updates.

  Preview reconstruction yields between batches. The last complete painting
  and the current draft stay visible until the new painting is ready. Bounded
  checkpoints speed up undo and repeated seeks when settings stay the same.
  Exports use a separate paint session. Each requested frame completes before
  encoding.

  Unchanged paintings skip raster work and GPU texture uploads. The GPU and
  Canvas 2D use the same compositor and support the same Master FX and
  exports. The same stroke limit applies to active brushes. Many paths that span the
  frame can use substantial memory. See the
  [GIF Paint benchmark](docs/architecture/paint-performance.md).

- **Symmetry canvas.** Drop images or GIFs onto the canvas to create layers.
  Each layer has position, rotation, scale, blend mode, and opacity controls.
  Choose mirror, quad, or radial symmetry. Animate motion with sine and noise
  modulators.

- **Polygon tiler.** Fill preset or hand-drawn polygons with a repeating image
  or GIF texture. This mode has its own repeat patterns and Voronoi
  partitioning. You can animate scale, rotation, and offset.

  The Brush tool creates tapered, pressure-sensitive shapes. It uses pen
  pressure or simulates pressure from mouse speed. You can edit size, taper,
  roughness, flat-nib angle, size breathing, and draw-on animation.

  Add an optional underpainting image to trace polygons. The Stack has a
  visibility toggle and an opacity control. The project stores the
  underpainting. It stays out of exports and live output.

  Select a texture folder with GIF, PNG, JPEG, or WebP files. Each new preset,
  pen, or brush shape gets a random texture from that folder. Use the
  Inspector's Texture tab to shuffle textures or select another one from the
  folder. The project stores the folder.

- **3D space.** Work with textured meshes, camera depth, 3D deformation,
  spatial symmetry, and animated transforms.

- **GIF flythrough.** Select a folder of GIFs. Three.js builds a seeded,
  deterministic particle field that moves past the camera. GIFs keep their
  source aspect ratios. Choose camera-facing, XY, XZ, or YZ planes. Modulate
  speed, drift, spin, and scale.

- **GIF Rings.** Fly through an endless corridor of separate GIF rings. Each
  ring repeats one source at its original aspect ratio. Set GIFs per ring,
  speed (including reverse), radius, spacing, size, twist, rotation, radial
  orientation, and GIF rotation offset. Invert Z stacking to draw smaller inner
  rings over larger outer rings.

  Set the tunnel curve, camera offsets, pitch, yaw, roll, roll speed, vanishing
  point, and field of view. Sine and Noise modulators animate the curve,
  camera offset, vanishing point, and camera rotation. Set playback speed,
  phase, shuffle, and depth fog.

  Use **Size Sweep** to animate GIF size between two values at a set speed.
  **Ring Spread** makes the wave travel along the corridor. Each GIF can
  also use **Size Noise** with amplitude and period controls. **Position Noise**
  moves each GIF around its X/Y position on its ring. Set its amplitude,
  period (the noise wavelength in world units), and speed.

  Folder libraries can include static images. Project format version 7
  introduced embedded libraries for this mode. Slapchop can still read
  projects from versions 1 to 6.

- **GIF Tunnel.** Cover a low-poly tunnel with an ordered or seeded library
  of GIFs and static images. The tunnel advances continuously and bends along
  a procedural path. Set ring detail, pane occupancy, palette or transparent
  gaps, UV crop, and camera settings. You can also set synchronized or
  phase-shifted playback, fog, twist, and path modulation.

  Use **Scale Sweep** to animate pane scale between two values at a set speed.
  **Ring Spread** makes the wave travel along the tunnel. Each pane can also
  use **Scale Noise** with amplitude and period controls.

- **GIF Grid.** Stretch animated GIFs from a folder across an elastic grid.
  Set rows, columns, gutters, and margins. Animate row heights and column
  widths independently with wave strength, speed, frequency, phase, direction,
  and a secondary harmonic. **Organic Drift** gives the grid smooth, seeded
  variation with strength, speed, and spatial scale controls.

  **Directional Wave** bends shared cell corners with angle and direction
  rotation controls. **Ripple** sends waves outward or inward from a movable
  center. These patterns pin the perimeter and limit deformation to keep the
  cells convex. They need at least two rows and two columns. Deformation
  strength ranges from 0 to 5. Slapchop limits high strengths only as needed
  to prevent cells from folding.

  Set the travel and direction rotation speeds to zero to freeze deformation.
  Adjust individual row and column base sizes, GIF playback, per-cell
  playback phase, library order, and seeded shuffle. Images stretch to fill
  cells without cropping.

  Folder selection replaces the library. **Add GIF files** adds to the library.
  This mode requires animated GIFs. Projects embed all assets. The GPU and
  Canvas 2D use the same rules for layout.

- **GIF Glitch.** Build a growing collage from a folder of animated GIFs.
  Each spawn interval adds a new GIF and freezes the scene beneath it. The
  incoming GIF's frame-to-frame motion moves blocks of the frozen image.
  Macroblocks switch to the clean GIF over the glitch-in duration. New glitches
  can overlap GIFs that are still recovering.

  Block corruption creates artifacts from the image. It repeats neighboring
  blocks, smears rows downward, bleeds color from the incoming GIF, and reduces
  blocks to a few flat cells. Empty background stays clean.

  Set spawn interval, glitch-in duration, tile size and variation, tilt,
  motion displacement, block size, block corruption, and feedback decay.
  Choose a clustered, scattered, motion-weighted, or directional sweep
  recovery pattern. You can also set GIF speed, seeded shuffle, and background.
  The live preview applies edits to the running collage. Exports start from an
  empty frame at time 0. This mode requires animated GIFs. Projects embed the
  sources.

  Both looks use the same collage, timing, recovery order, and artifacts. The
  GPU renders the **full** look. It uses the incoming GIF's motion to warp the
  frozen scene with subpixel precision. The motion-compensated **Residual**
  adds color and edges from the new GIF to the frozen image. Glitched blocks
  show codec-style chroma bleed. Recovering regions grow with soft edges.

  The full look keeps up to 40 settled GIFs in motion and freezes the oldest
  ones first. The **lite** look comes from the original Canvas 2D renderer.
  It moves whole blocks and keeps 14 settled GIFs in motion. The Residual
  control is available only in the full look.

  WebGPU and WebGL use the full look by default. Open `/?glitch=lite` to see the
  lite look on the same backend. Canvas 2D always uses the lite look. This
  applies when you select Canvas 2D or when the GPU fails at startup or during
  a session. The Inspector shows a notice when Canvas 2D uses the lite look.
  Exports use the same renderer and look as the live canvas.

- **GIF Kaleidoscope.** Use feedback to turn a folder of GIFs into a
  continuous seeded mandala. Each step transforms the previous frame with
  zoom, swirl, drift, and trail decay. It mirrors the result into wedges
  around a center. Load GIFs or stills in the Stack, then choose **Stamp
  symmetry** in the Inspector.

  - **Slice** is the original look and the default. The same wedge cuts both
    fresh stamps and feedback. **Fixed center** plays the first source.
    **Drifting sources** spawns images from the library with adjustable
    lifetime, interval, speed, and size variation.
  - **Hybrid** starts **Infinite Bloom**. Complete images cross wedge seams
    and feed the next step's mirrored echoes. Each new ring takes the next
    source in library order. **Seeded shuffle** rearranges each pass.
    Copies in one ring play in sync. Older rings move outward and fade into
    the feedback. **Upright** keeps subjects level as they orbit. **Radial**
    points the top of each copy away from the center.

  Hybrid starts with six copies per ring, up to three generations, and a new
  ring every 1.6 seconds. The third ring arrives at 3.2 seconds. Set **Copies**
  from 2 to 12 and **Active generations** from 1 to 4. **Inner radius** and
  **Stamp size** (requested height) use fractions of the short side. **Fit**
  shrinks images to leave room for neighbors on the same ring. Different
  rings can overlap. For wide clips, reduce Stamp size or increase Drift speed
  to separate the rings. Turn Fit off to let adjacent copies overlap.

  **Drift speed** moves sources in design pixels per second. **Bloom** zooms
  the feedback independently. Each look remembers its own size and drift.
  **Segments** (2–32) and **Mirror wedges** set the feedback pattern. **Spiral**
  twists source positions with distance. **Spin** rotates the displayed field.

  Seeded motion can make bloom alternate between expansion and contraction.
  Swirl swing can reverse direction. Center orbit moves the zoom center to
  produce off-axis nautilus spirals. Each oscillator has its own period.
  **Wander** adds a shared seeded harmonic. Each oscillator repeats exactly
  each period, so exports of whole periods loop its motion.

  Set the background, feedback tint, and trail desaturation. The live
  preview applies slider edits to the running mandala. Switching stamp symmetry
  or changing the library restarts the field. Exports start from an empty
  frame at time 0 and replay the same seeded sequence. This mode accepts
  static images and animated GIFs. Projects embed the sources.

  Feedback passes through the fold. Each pixel reads from the unit wedge.
  Content that swirls or drifts past one wedge appears in its mirrored
  neighbors. This process builds the mandala recursively.

  The GPU reference look folds the image per pixel. WebGL2 (the desktop app)
  uses half-float trails. WebGPU uses dithered 8-bit trails. Both fade dim
  pixels at the true trail rate.

  The Canvas 2D fallback uses the same symmetry, staging, and timing. Its
  8-bit trails can show banding, faint residue in dim areas, and faint seams
  between wedges. Per-pixel desaturation is available only in the GPU look.
  Exports use the same renderer as the live canvas.

- **GIF Voronoi.** Divide the flat output stage into a seeded field of organic
  cells. Fill the cells from a sortable folder library of GIFs. Set cell
  density, irregularity, animated point drift, and occupancy. Choose scan,
  radial, or scattered assignment. Set cover crop, playback phase, gutters,
  backgrounds, and palette or transparent blanks.

- **GIF Landscape.** Fly continuously over a seeded terrain grid. Noise
  displaces the grid, and animated GIFs from a folder tile it. Shape the
  mountains, ridges, plateaus, and canyons. Set the camera, fog, and mesh
  density.

  Build a concentric sky around a movable sun with GIF folders. Each ring
  receives one repeatable GIF. Sine and noise modulators animate terrain
  relief, flight velocity, camera, sun placement, ring width, and the texture
  mapping for each sky folder.

## Library (Are.na)

The Library collects images into named **virtual folders** on this device.
Any folder destination can load one of these folders. Open the Library with
the library icon in the Stack header. On desktop, you can also use
**File › Library…** or ⇧⌘L.

### Network and privacy

- Slapchop only reads from Are.na. It never creates, edits, or uploads items
  in your account. Slapchop never sends your work anywhere.
- The app requests channels and blocks directly from `api.are.na`. It
  requests thumbnails and original files directly from Are.na's content
  delivery network (CDN). Slapchop uses no server or proxy for these requests.
- The app loads pages only when you request them. Are.na's free tier allows
  120 reads per minute. **Select all on channel** limits its request rate to
  stay within that allowance.

### Connect a token

1. Sign in to Are.na.
2. Open <https://www.are.na/settings/personal-access-tokens>.
3. Create a personal access token.
4. Copy the token.
5. Open Settings from the Library or with ⌘, on desktop.
6. Paste the token under **Integrations › Are.na**.
7. Choose **Connect**.

Slapchop tests the token with Are.na and shows `@your-slug · tier` before
it keeps the token. By default, Slapchop keeps the token in memory until the
app closes or you reload the tab. Enable **Remember on this device** to keep
the token between sessions.

| Platform | Where a remembered token lives |
| --- | --- |
| Browser | This site's `localStorage`. Scripts on the same origin can read it. Clear the site's data to remove the token. |
| Desktop app | The app's WebView `localStorage`. Scripts in Slapchop can read it. Slapchop keeps the token outside the macOS Keychain. |

**Forget token** removes both the in-memory and the remembered copies.
Slapchop never writes tokens to project files, undo history, logs, or error
messages.

### Browse, select, and import

- **Browse.** Open **My channels** or use a URL or slug to open any channel.
  This includes channels within channels (`gifnation › textural-gifs`).
  Choose **Load more** to load more pages. Search is available only for
  Premium accounts.
- **GIF thumbnails.** Hover or focus a tile for 400 ms to animate it.
  **Load stills** automatically generates square thumbnails for visible
  tiles in a channel or search. A first visit can download full GIFs.
  Saved folders generate stills from local files. At most two previews load
  at once, with one thumbnail encoder and one animated tile. Scrolling
  away releases tile images and cancels unneeded downloads.
- **Settings › Browsing cache.** Slapchop keeps up to 50 MiB of stills and
  512 MiB of recent original GIFs in a separate IndexedDB database on this
  device. Both limits are adjustable. This includes private images, even
  when you don't remember the token. Disable **Keep recent GIFs on this
  device** to remove cached originals and stop retaining them. **Clear
  browsing cache** removes both kinds. Forgetting the token or changing
  accounts also clears the cache. None of these actions deletes saved
  folders. Slapchop evicts least recently used images first and can reuse
  cached originals for imports. For lasting access, add images to a folder.
- **Select.** Click an item, Shift-click a range, or use the arrow keys and
  Space. The selection persists across channels. **Select all on channel**
  asks for confirmation if the channel contains more than 200 blocks. You can
  cancel the selection operation.
- **Import.** Choose **Add to folder** to download the original files.
  Slapchop accepts GIF, PNG, JPEG, and WebP files up to 20 MiB and 2048 px per
  side. It stores each original once. If a download fails, Slapchop lists it
  with **Retry**. If you cancel an import, Slapchop adds nothing.
- **Folders.** You can rename or delete a folder. You can also reorder or
  remove its items. To move an item, drag its handle or use Space and the arrow
  keys on the handle. Each item links to its Are.na block and original source.
  The Library shows storage use for each folder and for all folders.

### Load a folder into a mode

The Library button beside each folder control lists available folders. It
shows how many items in each folder the destination can use. These controls
include the texture folder, Flythrough, Tunnel, Rings, Voronoi, Landscape
terrain and sky, Grid, Glitch, Kaleido, and Paint.

Tunnel, Rings, Voronoi, and Paint offer **Add** and **Replace**. The other
destinations replace the current sources. To replace a selected Landscape sky
folder, use the Inspector.

Slapchop skips and counts items the mode cannot use. For example, a mode that
needs animated GIFs skips static images. If the mode cannot use any item from
a folder, it keeps its current sources. The summary reports what the mode
kept. If a GIF fails to decode, the summary reports "couldn't be decoded"
instead of "loaded".

### Library storage

Library folders and their cached images stay on this device. Project files
and undo history exclude the Library and its cache.

| Platform | Where library data lives |
| --- | --- |
| Browser | IndexedDB for this origin (for example `http://localhost:3000`), in each browser profile. When you create your first folder, Slapchop requests persistent storage. The browser can deny that request. Clearing the site's data deletes the Library. Storage pressure can also delete data for an origin without persistent storage. |
| Desktop app | The app's WKWebView IndexedDB is separate from browser storage. The Library survives app restarts and updates. |

When you delete a folder, Slapchop also deletes its cached images if no other
folder uses them. The open document keeps the images it already uses.

Saved projects embed the images a mode loaded. You can open a project
without the Library, a token, or a network connection. Deleting a folder or
clearing site data does not affect saved projects.

## Interface theme

All modes use the same dark graphite theme. Semantic color tokens in
`src/index.css` supply the interface colors independently of Tailwind hue
families. Neutral graphite shows structure and the relative importance of
text. Green marks selection, checked states, sliders, progress, focus, and
live or successful status. Magenta is a secondary accent only for Master FX.
Amber marks warnings and the drawing and origin handles. Red marks errors
and destructive actions.

Modes differ in their names, icons, controls, and output. The theme applies
only to the application interface. Project colors, creative palette presets,
renderer materials, exported pixels, and the red/green/blue X/Y/Z axes of
the 3D gizmo use their own colors. See
`docs/architecture/ui-color-system.md` for the palette and its rules.

## Inspector controls

Click a group header or use the keyboard to expand or collapse its settings.
**Expand all** and **Collapse all** stay at the top of each toolbar. In the
Inspector, these actions include nested motion controls, Master FX modules, and
Output.

You can expand each group independently. Each mode remembers its layout when
you switch selections or tabs during the session. Collapsing a group keeps
effects active and leaves the document and undo history intact.

Click a slider value to enter an exact number. Rate controls for motion, GIF
playback, deformation, and animated effects use a logarithmic slider. The
slider gives more space to low rates. It has a separate stop at zero and
supports values as low as `0.001`. These controls keep their full upper range.

Texture mapping editors include rotation and the Repeat, Mirror, Mirror X,
and Mirror Y tiling options. These controls apply to polygon fills, 3D mesh
texture coordinates (UVs), tunnel panes, GIF Voronoi cells, landscape terrain,
and each landscape sky folder. Meshes, tunnel panes, and terrain also offer
**Clamp to Edge**. Tunnel **UV Scale** and Voronoi **Cover Zoom** accept values
below 1 to show multiple tiles. Projects store texture settings. Older
projects keep their mapping defaults.

### Project format history

Slapchop saves projects in format version 21 (V21). The changes below are
additions to the previous format unless the entry describes a change in
behavior. Builds that predate a format reject files in that format.

- **V12.** This version adds embedded GIF Paint sources, frozen paths, and
  replay controls. Projects from V1 to V11 still open with their existing
  motion. Projects with Autopaint use GIF Paint payload version 2. Projects
  without Autopaint settings use payload version 1. Current builds read both
  payload versions. Earlier builds reject an unsupported paint payload to
  prevent loss of Autopaint settings.

  Existing V12 files need no migration. They keep their replay flags, source
  timing, accumulation, and linear fading. Moving paths use saved spacing, so
  existing strokes can have fewer overlapping stamps. Pre-masked stamp
  caching refines brush-edge antialiasing. Edge pixels can differ slightly
  from those in the initial V12 renderer.

- **V13.** This version adds GIF Tunnel scale animation (**Scale Sweep** and **Scale Noise**),
  GIF Rings size animation (**Size Sweep** and **Size Noise**), and a GIF
  rotation offset.
- **V14.** This version adds GIF Rings **Position Noise**. Files from V12 to
  V15 restore the polygon underpainting and texture folder.
- **V15.** This version adds the canvas aspect. Files from V1 to V14 open in
  the original 9:16 portrait frame. Rejecting V15 files in earlier builds
  prevents those builds from displaying landscape or square projects in a
  portrait frame.
- **V16.** This version adds the GIF Glitch library and settings. Earlier
  files open with an empty Glitch library and default settings.
- **V17.** This version adds inverted Z stacking for GIF Rings. Earlier
  files open with standard far-to-near stacking.
- **V18.** This version adds GIF Rings modulators for tunnel curve, camera
  offset, vanishing point, and camera rotation. It also adds continuous
  **Roll Speed**. Earlier files open with these animations disabled.
- **V19.** This version adds the GIF Kaleidoscope library and settings.
  Earlier files open with an empty Kaleidoscope library and default settings.
- **V20.** This version adds GIF Kaleidoscope's seeded motion oscillators.
  These include bloom swing, swirl swing, center orbit, their periods, and
  **Wander**. Earlier files open with motion disabled.
- **V21.** GIF Kaleidoscope adds Hybrid stamping and Infinite Bloom settings.
  Earlier projects always open in Slice. V20 keeps its motion settings.
  Projects embed the ordered sources and settings. Playback rebuilds the
  rings and feedback from time zero.

Projects also record which mode was active at save time. Slapchop activates
that mode when you open the project. The field is optional. Files without it
open in the current mode, and earlier V15 builds ignore it.

### Master FX

Modes can use shared output effects. The **Master FX & Shader pipeline**
includes chromatic aberration (RGB split), duotone or gradient mapping,
CRT scanlines, film grain, bloom or glow, and color grading. The smudge
effect displaces the frame with a coarse, low-bit-depth vector map that
updates in steps. The pipeline includes motion modulation and one-click
presets.

## Rendering

Slapchop uses PixiJS v8 to render on the GPU. The browser prefers WebGPU.
The desktop app uses WebGL because WKWebView supports it reliably. Canvas
2D serves as a fallback and reference renderer. Use `?renderer=2d` to
force Canvas 2D. Use `?renderer=webgl` to reproduce the desktop GPU path in
the browser. Exports use the same renderer as the live canvas.

GIF Glitch uses a full GPU look and a simpler Canvas 2D fallback. The two
looks can differ at the pixel level. See
[the decision record](docs/architecture/glitch-gpu-first.md).
Use `?glitch=lite` to compare the Canvas 2D look on a GPU backend.

GIF Paint includes a retained GPU **Autopaint prototype**. Open `/?paint=gpu`
to prefer WebGPU. Open `/?paint=gpu&renderer=webgl` to use WebGL. The
prototype batches stamps into persistent GPU textures. Saved strokes and
drafts use their reference compositors.

Exact linear trails keep their timing. Expect small differences in alpha
and sampling compared to Canvas. Preview and export use separate sessions
of the selected backend. The reference compositor is the default.
`?renderer=2d` always uses Canvas. See the
[prototype measurements and compatibility limits](docs/architecture/paint-performance.md#october-26-2026-recommendation-3-retained-gpu-prototype).

## Canvas aspect

Choose an aspect in the Output section of the Inspector.

| Aspect | Design size |
| --- | --- |
| 9:16 (default) | 1080×1920 |
| 16:9 | 1920×1080 |
| 1:1 | 1080×1080 |

Slapchop stores the aspect in the project and in undo history. A change to the
aspect keeps each mode's content at the same scale around the frame center.
The frame widens, narrows, or crops the content. If you select the previous
aspect, Slapchop restores the original frame exactly.

GIF Grid, GIF Glitch, Autopaint, and GIF Voronoi adjust their layout to fill
the new frame. 3D Space keeps world units at design-pixel scale. The GIF
Flythrough, GIF Tunnel, and GIF Landscape cameras keep their vertical field
of view. These cameras show more or less of the scene at the sides. Slapchop
locks the aspect during an export or live-output stream.

## Exports

Choose Full, HD (2/3), or Compact (1/2) resolution. These settings use the
design size for the selected aspect. For 16:9, the sizes are 1920×1080,
1280×720, and 960×540.

Offline animation exports are frame-exact and deterministic. Slapchop
renders each frame at its exact timestamp. The browser encodes offline
video with WebCodecs. The desktop app streams frames through ffmpeg. These
offline exports do not drop frames.

- **MP4 (H.264).** The default format. It plays in QuickTime and has broad
  upload support.
- **WebM (VP9).**
- **ProRes 4444 (desktop app only).** Slapchop streams frame-exact raw RGBA
  to the bundled ffmpeg sidecar. The `prores_ks` encoder supports alpha for
  live visuals and video editing.
- **Animated GIF.** Slapchop uses gifenc to quantize and encode frames on a
  worker thread.
- **Frame sequences.** The desktop app writes PNG or JPEG files incrementally
  to a selected folder. It supports frame ranges and resume. The browser
  bundles the files into a ZIP archive.

For MP4, WebM, and ProRes, the desktop app streams rendered frames directly
to the bundled ffmpeg sidecar as raw RGBA. The sidecar writes the video
incrementally, so memory use does not grow with duration. These exports have
three encoder speeds (Fast, Balanced, and Quality). Each speed changes encoder settings. All speeds use the same resolution,
frame rate, effects, and frame-exact timing. Quality is the default.

Fast uses VideoToolbox hardware encoding where available. If hardware
encoding is unavailable, Slapchop uses software encoding and reports the
change. Desktop exports accept a start time and a duration of up to six
hours per job. By default, the app pauses the live preview while it
renders animation frames, then resumes from the same playback time. An
active TouchDesigner Live Output stream keeps the preview running.
Animated GIF and browser exports have a 10-second limit.

The browser builds exports in memory. If WebCodecs is unavailable or cannot
encode the selected codec, resolution, and frame rate, the export dialog
shows a message before export. Slapchop then records a real-time WebM with
MediaRecorder. It uses the WebM file extension and media type.

## TouchDesigner live output (WebRTC)

Slapchop streams the live canvas at its full design resolution directly
to TouchDesigner. It uses the live canvas frames without a second render.
The sender uses the browser's WebRTC stack and TouchDesigner's built-in
Signaling API. This needs no cloud service or Slapchop backend.

Use the desktop app or a local build served through `http://`. TouchDesigner's
signaling server uses plaintext `ws://`. Browsers block that WebSocket
connection from an HTTPS page. The hosted edition disables Live Output and
shows the reason.

### TouchDesigner setup

The palette WebRTC components require TouchDesigner 2022.21000 or newer.
Add and configure the components in TouchDesigner.

1. From **Palette → WebRTC**, add the `signalingServer`, `signalingClient`, and
   `webRTC` COMPs.
2. Keep the `signalingServer` Port at `9980`.
3. Enable **Active** on `signalingServer`.
4. On `signalingClient`, set Host to `ws://127.0.0.1`.
5. Set its Port to `9980`.
6. Enable **Forward to Subscribers**.
7. Enable **Active** on `signalingClient`.
8. Set the `webRTC` COMP's **Signaling Client** parameter to the nearby
   `signalingClient` COMP.

This parameter subscribes `webRTC` to incoming Offer, Answer, and ICE
messages. Start the stream in Slapchop.

1. Open **Live Output**.
2. Keep the default address `ws://127.0.0.1:9980`.
3. Select **Find Receivers**.
4. Select the TouchDesigner client.
5. Select **Start Stream**.

Set up the video input in TouchDesigner.

1. Add a **Video Stream In TOP**.
2. Set Mode to **WebRTC**.
3. Reference the WebRTC DAT inside the `webRTC` COMP.
4. Select the new connection.
5. Select the video track.
6. Connect a **Null TOP** after the Video Stream In TOP.

Use the Null TOP as the stable texture output for the rest of the network.
Start at 30 fps. TouchDesigner uses software to encode and decode WebRTC
video, so 60 fps can use substantial processing power. WebRTC video omits
Slapchop's alpha channel. If you stop or disconnect Live Output, Slapchop
closes the peer connection, media tracks, and signaling socket. If you only
close the dialog, the stream continues.

Slapchop asks the WebRTC encoder to keep the native design resolution. It
sets a limit of 12 Mbps at 30 fps and 24 Mbps at 60 fps. The Live Output
panel shows the actual encoded resolution, frame rate, send rate, and any
bandwidth or CPU limit the browser reports. These settings give priority
to resolution. WebRTC can still drop frames or reduce quality if software
encoding is too slow.

To prevent additional scaling at the receiver, set **Output Resolution** to
**Use Input** in the Video Stream In TOP. Disable
**Use Global Res Multiplier**.

## Standalone TouchDesigner animations

[GIF Rings v2](tools/touchdesigner/gif_rings_v2.py) and
[GIF Tunnel v2](tools/touchdesigner/gif_tunnel_v2.py) build standalone
TouchDesigner components from a Text DAT. Each script supports a GIF or
image folder, an ordered list of live TOPs, or a BASE/COMP that publishes
`tex_*` TOPs.

Live textures stay on the GPU. Their upstream networks control playback.
The original `gif_rings.py` and `gif_tunnel.py` scripts are still available
in their original form. The v2 scripts build separate COMPs. See the
[TouchDesigner setup and validation guide](tools/touchdesigner/README.md).
