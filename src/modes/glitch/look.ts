import type { RendererStatus } from '../../renderer/loop';

/**
 * Whether GPU backends draw GIF Glitch with the GPU-first renderer, per
 * docs/architecture/glitch-gpu-first.md. It is the default; `?glitch=lite`
 * keeps the Canvas 2D renderer on a GPU backend, for comparing the looks.
 * Canvas 2D sessions always draw the lite look.
 */
export function isGpuGlitchEnabled(): boolean {
  return typeof window === 'undefined' || new URLSearchParams(window.location.search).get('glitch') !== 'lite';
}

/**
 * The look the live preview and exports get: 'full' from the GPU renderer
 * (warp, residual, codec artifacts), 'lite' from the Canvas 2D block-copy
 * renderer, or 'pending' before the backend is known.
 */
export type GlitchLook = 'pending' | 'full' | 'lite';

export function glitchLook(status: RendererStatus, gpuGlitchEnabled: boolean): GlitchLook {
  if (status === 'pending') return 'pending';
  return status !== 'canvas2d' && gpuGlitchEnabled ? 'full' : 'lite';
}
