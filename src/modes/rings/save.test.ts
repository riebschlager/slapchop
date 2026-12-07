import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveProject, restoreProjectDocument } from '../../lib/project';
import { saveBlob } from '../../lib/native';
import { clearHistory, getDocumentSnapshot, redo, undo, useStore } from '../../store';
import { DEFAULT_RINGS } from './model';

vi.mock('../../lib/native', () => ({ saveBlob: vi.fn() }));
const initial = getDocumentSnapshot();
afterEach(() => {
  useStore.getState().loadDocument(initial);
  clearHistory();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ring document integration', () => {
  it('saves a self-contained ring library with all ring settings and restores it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['source'], { type: 'image/png' }) }));
    vi.stubGlobal('FileReader', class {
      result = 'data:image/png;base64,c291cmNl';
      onload?: () => void;
      readAsDataURL() { this.onload?.(); }
    });
    const rings = { ...DEFAULT_RINGS, gifsPerRing: 19, speed: -500, ringPhase: 0.3, gifRotation: -90,
      cameraPitch: 15, cameraYaw: -30, cameraRoll: 45, cameraRollSpeed: -24,
      vanishingX: 280, vanishingY: -140, curveX: -32, curveY: 21, ringAspect: 1.6, taper: 0.35, invertZ: true,
      motionCurveX: { type: 'sine' as const, speed: 0.5, amplitude: 25, phase: 0.2 },
      motionCameraX: { type: 'noise' as const, speed: 1.1, amplitude: 300, phase: 1.4 },
      motionVanishingY: { type: 'sine' as const, speed: 0.25, amplitude: 180, phase: 0 },
      motionCameraPitch: { type: 'sine' as const, speed: 0.8, amplitude: 20, phase: 0.5 },
      motionCameraRoll: { type: 'noise' as const, speed: 0.4, amplitude: 45, phase: 2.1 },
      sizeMotion: { ...DEFAULT_RINGS.sizeMotion, sweep: true, min: 120, max: 900, noise: true, noisePeriod: 3 },
      positionNoise: { enabled: true, amplitude: 340, period: 1200, speed: 1.75 } };
    useStore.getState().loadDocument({ ...initial, rings, ringsAssets: [
      { id: 'saved', name: 'source.png', src: 'blob:source', width: 20, height: 40 }
    ] });
    await saveProject();
    const blob = vi.mocked(saveBlob).mock.calls.at(-1)![0];
    const payload = JSON.parse(await blob.text());
    expect(payload.version).toBe(20);
    expect(payload.ringsAssets[0].src).toBeUndefined();
    const id = payload.ringsAssets[0].assetId;
    expect(payload.assets[id].dataUrl).toBe('data:image/png;base64,c291cmNl');
    const restored = restoreProjectDocument(payload, new Map([[id, { src: 'blob:restored' }]]));
    expect(restored.rings).toEqual(rings);
    expect(restored.ringsAssets[0]).toMatchObject({ src: 'blob:restored', width: 20, height: 40 });
  });
  it('undoes settings and library edits without changing the active mode or tunnel', () => {
    vi.useFakeTimers();
    clearHistory();
    const tunnel = useStore.getState().tunnel;
    useStore.getState().setAppMode('rings');
    vi.advanceTimersByTime(400);
    useStore.getState().updateRings({ gifsPerRing: 23 });
    undo();
    expect(useStore.getState().rings.gifsPerRing).toBe(initial.rings.gifsPerRing);
    expect(useStore.getState().appMode).toBe('rings');
    redo();
    expect(useStore.getState().rings.gifsPerRing).toBe(23);
    expect(useStore.getState().tunnel).toBe(tunnel);
  });
});
