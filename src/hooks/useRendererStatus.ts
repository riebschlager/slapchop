import { useSyncExternalStore } from 'react';
import { getRendererStatus, RendererStatus, subscribeToRendererStatus } from '../renderer/loop';

/** The live preview's backend, re-rendering when it resolves or falls back. */
export function useRendererStatus(): RendererStatus {
  return useSyncExternalStore(subscribeToRendererStatus, getRendererStatus);
}
