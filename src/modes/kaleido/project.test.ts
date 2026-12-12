import { afterEach, expect, it, vi } from 'vitest';
import { saveProject, restoreProjectDocument } from '../../lib/project';
import { saveBlob } from '../../lib/native';
import { clearHistory, getDocumentSnapshot, redo, undo, useStore } from '../../store';
import { DEFAULT_KALEIDO, normalizeKaleido } from './model';

vi.mock('../../lib/native', () => ({ saveBlob: vi.fn() }));
const initial = getDocumentSnapshot();
afterEach(() => { useStore.getState().loadDocument(initial); clearHistory(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('embeds and restores GIF Kaleidoscope sources and every control in V21', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['gif'], { type: 'image/gif' }) }));
  vi.stubGlobal('FileReader', class {
    result = 'data:image/gif;base64,Z2lm';
    onload?: () => void;
    readAsDataURL() { this.onload?.(); }
  });
  const kaleido = normalizeKaleido({
    stampSymmetry: 'hybrid', copies: 5, innerRadius: 0.21, orientation: 'radial', generations: 4,
    generationInterval: 2.05, fit: false, hybridScale: 0.23, hybridDrift: 110,
    segments: 12, mirror: false, spiral: 33, spin: -12,
    sourceMode: 'drift', stampInterval: 0.6, sourceScale: 0.5, scaleVariation: 0.4,
    sourceLife: 6, drift: 120, shuffle: true, gifSpeed: 1.5,
    bloom: 1.15, swirl: -30, driftX: 40, driftY: -20, trail: 0.9, sourceOpacity: 0.7,
    bloomSwing: 0.45, bloomPeriod: 8, swirlSwing: 60, swirlPeriod: 5, orbitRadius: 120, orbitPeriod: 10, motionWander: 0.8,
    backgroundColor: '#112233', tintColor: '#ff8844', tintStrength: 0.25, trailDesaturate: 0.5, seed: 4242
  });
  const gifData = { width: 100, height: 50, totalDurationMs: 1000, frames: [] };
  useStore.getState().loadDocument({
    ...initial, kaleido,
    kaleidoAssets: [
      { id: 'gif', name: 'test.gif', src: 'blob:gif', gifData },
      { id: 'still', name: 'test.png', src: 'blob:png', width: 64, height: 64 }
    ]
  });
  await saveProject();
  const blob = vi.mocked(saveBlob).mock.calls.at(-1)![0];
  const payload = JSON.parse(await blob.text());
  expect(payload.version).toBe(21);
  expect(payload.kaleidoAssets[0].src).toBeUndefined();
  const id = payload.kaleidoAssets[0].assetId;
  expect(payload.assets[id].dataUrl).toBe('data:image/gif;base64,Z2lm');
  const materialized = new Map([
    [id, { src: 'blob:restored', gifData }],
    [payload.kaleidoAssets[1].assetId, { src: 'blob:restored-still' }]
  ]);
  const restored = restoreProjectDocument(payload, materialized);
  expect(restored.kaleido).toEqual(kaleido);
  const legacy = restoreProjectDocument({ ...payload, version: 20 }, materialized);
  expect(legacy.kaleido).toMatchObject({
    stampSymmetry: 'slice', copies: DEFAULT_KALEIDO.copies, orientation: 'upright',
    bloomSwing: 0.45, orbitRadius: 120, sourceMode: 'drift', drift: 120
  });
  expect(restored.kaleidoAssets).toEqual([
    { id: 'gif', name: 'test.gif', src: 'blob:restored', gifData },
    { id: 'still', name: 'test.png', src: 'blob:restored-still', gifData: undefined }
  ]);
  expect(() => restoreProjectDocument(payload)).toThrow('GIF Kaleidoscope source');
});

it('opens V18 with an empty kaleido library and defaults, ignoring stray kaleido fields', () => {
  const restored = restoreProjectDocument({ app: 'slapchop', version: 18, savedAt: '', canvasBg: '#000000', canvasAspect: '9:16',
    layers: [], polygonLayers: [], mesh3dLayers: [], flythroughAssets: [], ringsAssets: [], rings: initial.rings, tunnelAssets: [],
    gifVoronoiAssets: [], landscapeTerrainAssets: [], landscapeSkySources: [], gridAssets: [], grid: initial.grid,
    paint: { version: 1, assets: [], strokes: [] }, glitchAssets: [], glitch: initial.glitch, assets: {},
    ...{ kaleidoAssets: [{ id: 'x', name: 'x.gif', assetId: 'missing' }], kaleido: { seed: 9 } } } as never);
  expect(restored.kaleidoAssets).toEqual([]);
  expect(restored.kaleido).toEqual(DEFAULT_KALEIDO);
});

it('opens V19 with motion off, ignoring stray motion fields', () => {
  const restored = restoreProjectDocument({ app: 'slapchop', version: 19, savedAt: '', canvasBg: '#000000', canvasAspect: '9:16',
    layers: [], polygonLayers: [], mesh3dLayers: [], flythroughAssets: [], ringsAssets: [], rings: initial.rings, tunnelAssets: [],
    gifVoronoiAssets: [], landscapeTerrainAssets: [], landscapeSkySources: [], gridAssets: [], grid: initial.grid,
    paint: { version: 1, assets: [], strokes: [] }, glitchAssets: [], glitch: initial.glitch, assets: {}, kaleidoAssets: [],
    kaleido: { ...DEFAULT_KALEIDO, stampSymmetry: 'hybrid', segments: 10, bloomSwing: 0.5, orbitRadius: 200 } } as never);
  expect(restored.kaleido).toEqual({ ...DEFAULT_KALEIDO, segments: 10 });
});

it('rejects duplicate kaleido source ids', () => {
  const base = { app: 'slapchop' as const, version: 20 as const, savedAt: '', canvasBg: '#000000', canvasAspect: '9:16' as const,
    layers: [], polygonLayers: [], mesh3dLayers: [], flythroughAssets: [], ringsAssets: [], rings: initial.rings, tunnelAssets: [],
    gifVoronoiAssets: [], landscapeTerrainAssets: [], landscapeSkySources: [], gridAssets: [], grid: initial.grid,
    paint: { version: 1 as const, assets: [], strokes: [] }, glitchAssets: [], glitch: initial.glitch,
    kaleido: DEFAULT_KALEIDO, assets: {} };
  const source = { id: 'dup', name: 'a.gif', assetId: 'a' };
  expect(() => restoreProjectDocument({ ...base, kaleidoAssets: [source, source] }, new Map([['a', { src: 'blob:a' }]])))
    .toThrow('invalid or duplicate source');
});

it('undoes and redoes kaleido controls and source removal', () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 60_000);
  const gifData = { width: 1, height: 1, totalDurationMs: 100, frames: [] };
  useStore.getState().loadDocument({ ...initial, kaleidoAssets: [{ id: 'a', name: 'a.gif', src: 'a', gifData }] });
  clearHistory();
  useStore.getState().setAppMode('gif-kaleido');
  vi.advanceTimersByTime(400);
  useStore.getState().updateKaleido({ segments: 16, trail: 0.95, stampSymmetry: 'hybrid' });
  undo();
  expect(useStore.getState().kaleido).toEqual(initial.kaleido);
  redo();
  expect(useStore.getState().kaleido.segments).toBe(16);
  for (const copies of [7, 8, 9]) {
    useStore.getState().updateKaleido({ copies });
    vi.advanceTimersByTime(200);
  }
  undo();
  expect(useStore.getState().kaleido).toMatchObject({ stampSymmetry: 'hybrid', copies: 6 });
  redo();
  expect(useStore.getState().kaleido.copies).toBe(9);
  useStore.getState().removeKaleidoAsset('a');
  undo();
  expect(useStore.getState().kaleidoAssets).toHaveLength(1);
  expect(useStore.getState().appMode).toBe('gif-kaleido');
});
