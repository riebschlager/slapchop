# GIF Glitch renders GPU-first

- **Status:** Accepted
- **Date:** 2026-11-28
- **Scope:** GIF Glitch mode only

## Context

GIF Glitch imitates datamoshing: a frozen scene is dragged around by an
incoming GIF's motion, then corrects into the new GIF. Real datamosh comes
from a decoder applying motion vectors **and per-pixel residuals** to the
wrong reference frame. The first implementation runs on Canvas 2D in both
renderers and can only copy whole blocks, because Canvas 2D has no signed
per-pixel arithmetic or sub-pixel warping, and per-pixel CPU passes are too
slow at 1080×1920. It also composites on the CPU and uploads a full-frame
texture to Pixi every frame.

The project invariant says PixiJS and Canvas 2D must stay aligned, with
Canvas 2D as the reference. [Independent creative modes](mode-independence.md)
lets each mode define its own live and fallback renderers.

## Decision

GIF Glitch has two renderers with **shared semantics and different fidelity**:

- **GPU (PixiJS, WebGPU and WebGL):** the reference look, with sub-pixel
  motion warping, motion-compensated residuals, chroma subsampling, and other
  codec artifacts, all in shaders on GPU-resident textures.
- **Canvas 2D:** a lesser fallback that keeps the current block-copy glitch.
  It runs for `?renderer=2d`, machines without WebGPU or WebGL2, and after the
  render loop falls back from a failing GPU.

Both renderers must agree on everything except per-pixel look: which GIFs
spawn, when, where, at what size and rotation; when each macroblock
recovers; and which macroblock artifacts occur. All of that comes from shared
pure TypeScript, never from shader-side logic, so the two renderers and any
two machines make the same structural decisions.

Determinism is kept. An export is a function of (time, document state) on
any renderer. Across different GPUs, exports may differ by small
floating-point amounts. Feedback is stored at 8 bits per channel and all
decisions are made on the CPU to keep that drift negligible.

## Consequences

- An export's look depends on the active renderer. The inspector says when
  the lite fallback is active, and the README documents it.
- GPU shaders need both GLSL (`#version 300 es`) and WGSL sources, because the
  browser prefers WebGPU and the Tauri build forces WebGL.
- Shader output is verified by headless-browser smoke tests, not Vitest. Pure
  logic (timeline, layout, recovery and corruption decisions, motion
  analysis) stays unit-tested.
- Other modes are unaffected; the PixiJS/Canvas 2D parity invariant still
  applies to them.
