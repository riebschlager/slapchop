import { afterEach, expect, it, vi } from 'vitest';
import { saveProject, restoreProjectDocument } from '../../lib/project';
import { saveBlob } from '../../lib/native';
import { clearHistory, getDocumentSnapshot, redo, undo, useStore } from '../../store';
import { DEFAULT_GLITCH, normalizeGlitch } from './model';

vi.mock('../../lib/native', () => ({ saveBlob: vi.fn() }));
const initial = getDocumentSnapshot();
afterEach(() => { useStore.getState().loadDocument(initial); clearHistory(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('embeds and restores GIF Glitch sources and every control in V16', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['gif'], { type: 'image/gif' }) }));
  vi.stubGlobal('FileReader', class {
    result = 'data:image/gif;base64,Z2lm';
    onload?: () => void;
    readAsDataURL() { this.onload?.(); }
  });
  const glitch = normalizeGlitch({
    spawnInterval: 0.8, glitchDuration: 2.4, tileScale: 1.1, scaleVariation: 0.7, rotation: 12,
    motionDisplacement: 2.1, blockSize: 32, corruption: 0.8, recoveryPattern: 'sweep', feedbackDecay: 0.3, residualGain: 0.35,
    gifSpeed: 1.5, shuffle: false, seed: 4242, backgroundColor: '#112233'
  });
  const gifData = { width: 100, height: 50, totalDurationMs: 1000, frames: [] };
  useStore.getState().loadDocument({ ...initial, glitch, glitchAssets: [{ id: 'gif', name: 'test.gif', src: 'blob:gif', gifData }] });
  await saveProject();
  const blob = vi.mocked(saveBlob).mock.calls.at(-1)![0];
  const payload = JSON.parse(await blob.text());
  expect(payload.version).toBe(18);
  expect(payload.glitchAssets[0].src).toBeUndefined();
  const id = payload.glitchAssets[0].assetId;
  expect(payload.assets[id].dataUrl).toBe('data:image/gif;base64,Z2lm');
  const restored = restoreProjectDocument(payload, new Map([[id, { src: 'blob:restored', gifData }]]));
  expect(restored.glitch).toEqual(glitch);
  expect(restored.glitchAssets).toEqual([{ id: 'gif', name: 'test.gif', src: 'blob:restored', gifData }]);
  expect(() => restoreProjectDocument(payload)).toThrow('GIF Glitch source');
});

it('opens V15 with an empty glitch library and defaults, ignoring stray glitch fields', () => {
  const restored = restoreProjectDocument({ app: 'slapchop', version: 15, savedAt: '', canvasBg: '#000000', canvasAspect: '9:16',
    layers: [], polygonLayers: [], mesh3dLayers: [], flythroughAssets: [], ringsAssets: [], rings: initial.rings, tunnelAssets: [],
    gifVoronoiAssets: [], landscapeTerrainAssets: [], landscapeSkySources: [], gridAssets: [], grid: initial.grid,
    paint: { version: 1, assets: [], strokes: [] }, assets: {},
    ...{ glitchAssets: [{ id: 'x', name: 'x.gif', assetId: 'missing' }], glitch: { seed: 9 } } });
  expect(restored.glitchAssets).toEqual([]);
  expect(restored.glitch).toEqual(DEFAULT_GLITCH);
});

it('opens a V16 file saved before Residual existed with the default gain', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['gif'], { type: 'image/gif' }) }));
  await saveProject();
  const blob = vi.mocked(saveBlob).mock.calls.at(-1)![0];
  const payload = JSON.parse(await blob.text());
  expect(payload.version).toBe(18);
  const { residualGain, ...older } = payload.glitch;
  expect(residualGain).toBe(DEFAULT_GLITCH.residualGain);
  const restored = restoreProjectDocument({ ...payload, version: 16, glitch: { ...older, seed: 77 } });
  expect(restored.glitch).toEqual({ ...DEFAULT_GLITCH, ...older, seed: 77, residualGain: DEFAULT_GLITCH.residualGain });
});

it('rejects duplicate glitch source ids', () => {
  const gifData = { width: 1, height: 1, totalDurationMs: 100, frames: [] };
  const base = { app: 'slapchop' as const, version: 16 as const, savedAt: '', canvasBg: '#000000', canvasAspect: '9:16' as const,
    layers: [], polygonLayers: [], mesh3dLayers: [], flythroughAssets: [], ringsAssets: [], rings: initial.rings, tunnelAssets: [],
    gifVoronoiAssets: [], landscapeTerrainAssets: [], landscapeSkySources: [], gridAssets: [], grid: initial.grid,
    paint: { version: 1 as const, assets: [], strokes: [] }, glitch: DEFAULT_GLITCH, assets: {} };
  const source = { id: 'dup', name: 'a.gif', assetId: 'a' };
  expect(() => restoreProjectDocument({ ...base, glitchAssets: [source, source] }, new Map([['a', { src: 'blob:a', gifData }]])))
    .toThrow('invalid or duplicate source');
});

it('undoes and redoes glitch controls and source removal', () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 60_000);
  const gifData = { width: 1, height: 1, totalDurationMs: 100, frames: [] };
  useStore.getState().loadDocument({ ...initial, glitchAssets: [{ id: 'a', name: 'a.gif', src: 'a', gifData }] });
  clearHistory();
  useStore.getState().setAppMode('gif-glitch');
  vi.advanceTimersByTime(400);
  useStore.getState().updateGlitch({ corruption: 0.9, recoveryPattern: 'motion' });
  undo();
  expect(useStore.getState().glitch).toEqual(initial.glitch);
  redo();
  expect(useStore.getState().glitch.recoveryPattern).toBe('motion');
  vi.advanceTimersByTime(400);
  useStore.getState().removeGlitchAsset('a');
  undo();
  expect(useStore.getState().glitchAssets).toHaveLength(1);
  expect(useStore.getState().appMode).toBe('gif-glitch');
});
