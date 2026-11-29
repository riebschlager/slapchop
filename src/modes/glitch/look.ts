import type { RendererStatus } from '../../renderer/loop';

/**
 * Which GIF Glitch renderer draws, per docs/architecture/glitch-gpu-first.md.
 * The GPU-first renderer is opt-in behind `?glitch=gpu` until it becomes the
 * default; flipping the default is a change to this function alone.
 */
export function isGpuGlitchEnabled(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('glitch') === 'gpu';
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
