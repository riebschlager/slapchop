import { decodeKaleidoStills } from './modes/kaleido/assets';
import { normalizeAutopaint, type AutopaintSettings } from './modes/paint/autopaint';
import { loadAnimatedGifAssets } from './lib/animatedGifAssets';
import { DEFAULT_PAINT_SETTINGS, EMPTY_PAINT, normalizePaintSettings, type PaintAsset, type PaintDocument, type PaintSettings, type PaintStroke } from './modes/paint/model';
import { loadGridAssets } from './modes/grid/assets';
import { DEFAULT_GRID, normalizeGrid, GridAsset, GridConfig } from './modes/grid/model';
import { DEFAULT_GLITCH, normalizeGlitch, GlitchAsset, GlitchConfig } from './modes/glitch/model';
import { createRingsResourceTracker } from './modes/rings/resources';
import { DEFAULT_RINGS, normalizeRings, RingsAsset, RingsConfig } from './modes/rings/model';
import { DEFAULT_KALEIDO, normalizeKaleido, KaleidoAsset, KaleidoConfig } from './modes/kaleido/model';
import { create } from 'zustand';
import { temporal } from 'zundo';
import { CanvasAspect, DEFAULT_CANVAS_ASPECT } from './lib/canvasSize';
import {
  AppMode,
  BrushToolSettings,
  Camera3dConfig,
  DEFAULT_BRUSH_TOOL,
  DEFAULT_CAMERA3D,
  DEFAULT_FLYTHROUGH,
  DEFAULT_GIF_VORONOI,
  DEFAULT_LANDSCAPE,
  DEFAULT_MASTER_FX,
  DEFAULT_TUNNEL,
  FlythroughAsset,
  FlythroughConfig,
  GifVoronoiAsset,
  GifVoronoiConfig,
  LandscapeAsset,
  LandscapeConfig,
  LandscapeSkySource,
  Layer,
  MasterFxConfig,
  Mesh3dLayer,
  Mesh3dPrimitive,
  PolygonLayer,
  PolygonPoint,
  PolygonTextureFolder,
  PolygonUnderpainting,
  TunnelAsset,
  TunnelConfig
} from './types';
import { parseGifFile } from './lib/gifUtils';
import { createNewPolygonLayer, createPresetPolygonPoints, pickFolderTexture } from './lib/polygonUtils';
import type { RecordedBrushStroke } from './lib/brushStroke';
import { createMesh3dLayer, createMesh3dPresetName } from './lib/mesh3dUtils';

export interface DocumentState {
  paint?: PaintDocument;
  layers: Layer[];
  polygonLayers: PolygonLayer[];
  mesh3dLayers: Mesh3dLayer[];
  camera3d: Camera3dConfig;
  flythroughAssets: FlythroughAsset[];
  flythrough: FlythroughConfig;
  gridAssets: GridAsset[];
  grid: GridConfig;
  glitchAssets: GlitchAsset[];
  glitch: GlitchConfig;
  ringsAssets: RingsAsset[];
  rings: RingsConfig;
  kaleidoAssets: KaleidoAsset[];
  kaleido: KaleidoConfig;
  tunnelAssets: TunnelAsset[];
  tunnel: TunnelConfig;
  gifVoronoiAssets: GifVoronoiAsset[];
  gifVoronoi: GifVoronoiConfig;
  landscapeTerrainAssets: LandscapeAsset[];
  landscapeSkySources: LandscapeSkySource[];
  landscape: LandscapeConfig;
  canvasBg: string;
  canvasAspect: CanvasAspect;
  masterFx: MasterFxConfig;
}

export interface AppState extends DocumentState {
  paint: PaintDocument;
  paintTool: PaintSettings;
  paintAssetId: string | null;
  selectedPaintStrokeId: string | null;
  paintEpoch: number;
  paintDraft: PaintStroke | null;
  loadPaintAssets: (files: File[], replace: boolean) => Promise<void>;
  removePaintAsset: (id: string) => void;
  selectPaintAsset: (id: string) => void;
  selectPaintStroke: (id: string | null) => void;
  updateAutopaint: (settings: Partial<AutopaintSettings>) => void;
  updatePaintTool: (settings: Partial<PaintSettings>) => void;
  updatePaintStroke: (id: string, updates: Partial<PaintStroke>) => void;
  commitPaintStroke: (stroke: PaintStroke) => void;
  deletePaintStroke: (id: string) => void;
  clearPaintStrokes: () => void;
  reorderPaintStroke: (id: string, overId: string) => void;
  restartPaint: (epoch: number) => void;
  setPaintDraft: (draft: PaintStroke | null) => void;
  appMode: AppMode;
  selectedLayerId: string | null;
  selectedPolygonId: string | null;
  selectedMesh3dId: string | null;
  selectedLandscapeSkySourceId: string | null;
  isDrawingPolygon: boolean;
  isBrushingPolygon: boolean;
  brushTool: BrushToolSettings;
  polygonUnderpainting: PolygonUnderpainting | null;
  polygonTextureFolder: PolygonTextureFolder | null;

  setAppMode: (mode: AppMode) => void;
  setCanvasBg: (color: string) => void;
  setCanvasAspect: (aspect: CanvasAspect) => void;
  loadDocument: (doc: DocumentState) => void;

  // Master FX
  updateMasterFx: (updates: Partial<MasterFxConfig>) => void;
  applyFxPreset: (preset: Partial<MasterFxConfig>) => void;
  resetMasterFx: () => void;

  // Symmetry layers
  addLayerFromFile: (file: File, x?: number, y?: number) => Promise<void>;
  selectLayer: (id: string | null) => void;
  updateLayer: (id: string, updates: Partial<Layer>) => void;
  deleteLayer: (id: string) => void;
  duplicateLayer: (id: string) => void;
  reorderLayers: (activeId: string, overId: string) => void;
  moveLayerUp: (id: string) => void;
  moveLayerDown: (id: string) => void;

  // Polygon layers
  addPresetPolygon: (type: 'triangle' | 'rectangle' | 'star' | 'hexagon') => void;
  uploadPolygonTexture: (file: File) => Promise<void>;
  finishDrawingPolygon: (points: PolygonPoint[]) => void;
  selectPolygon: (id: string | null) => void;
  updatePolygon: (id: string, updates: Partial<PolygonLayer>) => void;
  deletePolygon: (id: string) => void;
  duplicatePolygon: (id: string) => void;
  reorderPolygons: (activeId: string, overId: string) => void;
  movePolygonUp: (id: string) => void;
  movePolygonDown: (id: string) => void;
  toggleDrawPolygon: () => void;
  toggleBrushPolygon: () => void;
  updateBrushTool: (updates: Partial<BrushToolSettings>) => void;
  finishBrushStroke: (stroke: RecordedBrushStroke, seed: number) => void;
  loadPolygonUnderpainting: (file: File) => void;
  setPolygonUnderpainting: (underpainting: PolygonUnderpainting | null) => void;
  updatePolygonUnderpainting: (updates: Partial<Pick<PolygonUnderpainting, 'visible' | 'opacity'>>) => void;
  /** Resolves to the number of usable images; an empty folder leaves the current one in place. */
  /** `name` overrides the folder name read from `webkitRelativePath` (library folders have none). */
  loadPolygonTextureFolder: (files: File[], name?: string) => Promise<number>;
  setPolygonTextureFolder: (folder: PolygonTextureFolder | null) => void;
  shufflePolygonTexture: (id: string) => void;

  // 3D mesh layers
  addMesh3dPreset: (primitive: Mesh3dPrimitive) => void;
  uploadMesh3dTexture: (file: File) => Promise<void>;
  selectMesh3d: (id: string | null) => void;
  updateMesh3d: (id: string, updates: Partial<Mesh3dLayer>) => void;
  deleteMesh3d: (id: string) => void;
  duplicateMesh3d: (id: string) => void;
  reorderMesh3d: (activeId: string, overId: string) => void;
  moveMesh3dUp: (id: string) => void;
  moveMesh3dDown: (id: string) => void;
  updateCamera3d: (updates: Partial<Camera3dConfig>) => void;

  // GIF flythrough library and scene
  replaceFlythroughAssets: (files: File[]) => Promise<void>;
  removeFlythroughAsset: (id: string) => void;
  clearFlythroughAssets: () => void;
  updateFlythrough: (updates: Partial<FlythroughConfig>) => void;
  reseedFlythrough: () => void;

  replaceGridAssets: (files: File[]) => Promise<void>;
  addGridAssets: (files: File[]) => Promise<void>;
  removeGridAsset: (id: string) => void;
  clearGridAssets: () => void;
  reorderGridAssets: (activeId: string, overId: string) => void;
  updateGrid: (updates: Partial<GridConfig>) => void;

  replaceGlitchAssets: (files: File[]) => Promise<void>;
  addGlitchAssets: (files: File[]) => Promise<void>;
  removeGlitchAsset: (id: string) => void;
  clearGlitchAssets: () => void;
  reorderGlitchAssets: (activeId: string, overId: string) => void;
  updateGlitch: (updates: Partial<GlitchConfig>) => void;

  // GIF rings library and procedural scene
  replaceRingsAssets: (files: File[]) => Promise<void>;
  addRingsAssets: (files: File[]) => Promise<void>;
  removeRingsAsset: (id: string) => void;
  clearRingsAssets: () => void;
  reorderRingsAssets: (activeId: string, overId: string) => void;
  updateRings: (updates: Partial<RingsConfig>) => void;
  reseedRings: () => void;

  // GIF Kaleidoscope library and feedback scene
  replaceKaleidoAssets: (files: File[]) => Promise<void>;
  addKaleidoAssets: (files: File[]) => Promise<void>;
  removeKaleidoAsset: (id: string) => void;
  clearKaleidoAssets: () => void;
  reorderKaleidoAssets: (activeId: string, overId: string) => void;
  updateKaleido: (updates: Partial<KaleidoConfig>) => void;
  reseedKaleido: () => void;

  // GIF tunnel wallpaper library and procedural scene
  replaceTunnelAssets: (files: File[]) => Promise<void>;
  addTunnelAssets: (files: File[]) => Promise<void>;
  removeTunnelAsset: (id: string) => void;
  clearTunnelAssets: () => void;
  reorderTunnelAssets: (activeId: string, overId: string) => void;
  updateTunnel: (updates: Partial<TunnelConfig>) => void;
  reseedTunnel: () => void;

  // GIF Voronoi source library and deterministic mosaic
  replaceGifVoronoiAssets: (files: File[]) => Promise<void>;
  addGifVoronoiAssets: (files: File[]) => Promise<void>;
  removeGifVoronoiAsset: (id: string) => void;
  clearGifVoronoiAssets: () => void;
  reorderGifVoronoiAssets: (activeId: string, overId: string) => void;
  updateGifVoronoi: (updates: Partial<GifVoronoiConfig>) => void;
  reseedGifVoronoi: () => void;

  // GIF Landscape terrain atlas, concentric sky sources, and scene
  replaceLandscapeTerrainAssets: (files: File[]) => Promise<void>;
  clearLandscapeTerrainAssets: () => void;
  /** `name` overrides the folder name read from `webkitRelativePath` (library folders have none). */
  addLandscapeSkySource: (files: File[], name?: string) => Promise<void>;
  replaceLandscapeSkySource: (id: string, files: File[], name?: string) => Promise<void>;
  removeLandscapeSkySource: (id: string) => void;
  selectLandscapeSkySource: (id: string | null) => void;
  updateLandscapeSkySource: (id: string, updates: Partial<LandscapeSkySource>) => void;
  updateLandscape: (updates: Partial<LandscapeConfig>) => void;
  reseedLandscape: () => void;
}

function reorder<T extends { id: string }>(items: T[], activeId: string, overId: string): T[] {
  const oldIndex = items.findIndex(item => item.id === activeId);
  const newIndex = items.findIndex(item => item.id === overId);
  if (oldIndex === -1 || newIndex === -1) return items;
  const next = [...items];
  const [removed] = next.splice(oldIndex, 1);
  next.splice(newIndex, 0, removed);
  return next;
}

function swap<T>(items: T[], i: number, j: number): T[] {
  const next = [...items];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

const TUNNEL_IMAGE_EXTENSIONS = new Set(['gif', 'png', 'jpg', 'jpeg', 'webp']);

async function imageAssetsFromFiles(files: File[]): Promise<TunnelAsset[]> {
  const images = files.filter(file => {
    const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
    return file.type.startsWith('image/') || TUNNEL_IMAGE_EXTENSIONS.has(extension);
  });
  return Promise.all(images.map(async (file): Promise<TunnelAsset> => {
    const gifData = await parseGifFile(file);
    let width = gifData?.width;
    let height = gifData?.height;
    if (!width || !height) {
      try {
        const bitmap = await createImageBitmap(file);
        width = bitmap.width;
        height = bitmap.height;
        bitmap.close();
      } catch {
        // Static textures can still load from the object URL. Unknown source
        // dimensions use a square crop until the browser image is available.
      }
    }
    return {
      id: crypto.randomUUID(),
      name: file.name,
      src: URL.createObjectURL(file),
      gifData: gifData || undefined,
      width,
      height
    };
  }));
}

async function kaleidoAssetsFromFiles(files: File[]): Promise<KaleidoAsset[]> {
  const assets = await imageAssetsFromFiles(files);
  try {
    return await decodeKaleidoStills(assets);
  } catch (error) {
    for (const asset of assets) {
      URL.revokeObjectURL(asset.src);
      for (const frame of asset.gifData?.frames ?? []) if ('close' in frame.image) frame.image.close();
    }
    throw error;
  }
}

async function gifVoronoiAssetsFromFiles(files: File[]): Promise<GifVoronoiAsset[]> {
  const gifs = files.filter(file => file.type === 'image/gif' || file.name.toLowerCase().endsWith('.gif'));
  const parsed = await Promise.all(gifs.map(async (file): Promise<GifVoronoiAsset | null> => {
    const gifData = await parseGifFile(file);
    if (!gifData) return null;
    return {
      id: crypto.randomUUID(),
      name: file.name,
      src: URL.createObjectURL(file),
      gifData,
      width: gifData.width,
      height: gifData.height
    };
  }));
  return parsed.filter((asset): asset is GifVoronoiAsset => asset !== null);
}

async function landscapeAssetsFromFiles(files: File[]): Promise<LandscapeAsset[]> {
  const gifs = files.filter(file => file.type === 'image/gif' || file.name.toLowerCase().endsWith('.gif'));
  const parsed = await Promise.all(gifs.map(async (file): Promise<LandscapeAsset | null> => {
    const gifData = await parseGifFile(file);
    if (!gifData) return null;
    return {
      id: crypto.randomUUID(),
      name: file.name,
      src: URL.createObjectURL(file),
      gifData,
      width: gifData.width,
      height: gifData.height
    };
  }));
  return parsed.filter((asset): asset is LandscapeAsset => asset !== null);
}

function landscapeFolderName(files: File[], fallback: string): string {
  const relativePath = files[0]?.webkitRelativePath;
  return relativePath?.split('/')[0] || fallback;
}

const DEFAULT_UNDERPAINTING_OPACITY = 0.5;

// The underpainting sits outside undo history, so no snapshot can still refer
// to its object URL once it is replaced; release it immediately.
function replaceUnderpainting(
  previous: PolygonUnderpainting | null,
  next: PolygonUnderpainting | null
): PolygonUnderpainting | null {
  if (previous && previous.src !== next?.src) URL.revokeObjectURL(previous.src);
  return next;
}

// The texture folder sits outside undo history, but shapes (and their history
// snapshots) share its object URLs and decoded frames. On replacement, release
// only the assets that no present, past, or future polygon still references;
// with the folder gone, nothing else can reach them again.
function releaseTextureFolder(
  previous: PolygonTextureFolder | null,
  next: PolygonTextureFolder | null
): void {
  if (!previous || previous === next) return;
  const history = useStore.temporal.getState();
  const documents: Partial<DocumentState>[] = [useStore.getState(), ...history.pastStates, ...history.futureStates];
  const retained = new Set<string | undefined>(documents.flatMap(doc => (doc.polygonLayers ?? []).map(poly => poly.src)));
  next?.assets.forEach(asset => retained.add(asset.src));
  for (const asset of previous.assets) {
    if (retained.has(asset.src)) continue;
    URL.revokeObjectURL(asset.src);
    for (const frame of asset.gifData?.frames ?? []) {
      if ('close' in frame.image) frame.image.close();
    }
  }
}

// Every newly created shape takes a random folder texture. Avoiding the newest
// shape's texture keeps consecutive shapes visibly distinct.
function folderTextureForNewShape(): Partial<PolygonLayer> {
  const { polygonTextureFolder, polygonLayers } = useStore.getState();
  const asset = polygonTextureFolder
    && pickFolderTexture(polygonTextureFolder.assets, polygonLayers[polygonLayers.length - 1]?.src);
  return asset ? { src: asset.src, gifData: asset.gifData } : {};
}

const INITIAL_POLYGON = createNewPolygonLayer(
  'Hexagon Tile',
  createPresetPolygonPoints('hexagon', 220),
  { textureScale: 0.5, strokeColor: '#818cf8', fillColor: '#4f46e5' }
);

export const useStore = create<AppState>()(
  temporal(
    (set, get) => ({
      paint: { assets: [], strokes: [] },
      paintTool: { ...DEFAULT_PAINT_SETTINGS },
      paintAssetId: null,
      selectedPaintStrokeId: null,
      paintEpoch: 0,
      paintDraft: null,
      loadPaintAssets: async (files, replace) => {
        const loaded: PaintAsset[] = await loadAnimatedGifAssets(files);
        const current = get().paint;
        const used = new Set(current.strokes.map(stroke => stroke.assetId));
        const retained = replace ? current.assets.filter(a => used.has(a.id)).map(a => ({ ...a, retired: true })) : current.assets;
        if (retained.length + loaded.length > 256) {
          // Newly decoded assets have not entered document/history ownership yet.
          for (const asset of loaded) {
            URL.revokeObjectURL(asset.src);
            for (const frame of asset.gifData.frames) if ('close' in frame.image) frame.image.close();
          }
          throw new Error('GIF Paint supports up to 256 sources. Remove unused sources before adding more.');
        }
        set({ paint: { ...current, assets: [...retained, ...loaded] }, paintAssetId: loaded[0].id });
      },
      removePaintAsset: id => set(s => ({
        paint: { ...s.paint, assets: s.paint.assets.flatMap(a => a.id !== id ? [a]
          : s.paint.strokes.some(stroke => stroke.assetId === id) ? [{ ...a, retired: true }] : []) },
        paintAssetId: s.paintAssetId === id ? null : s.paintAssetId
      })),
      selectPaintAsset: id => set({ paintAssetId: id }),
      selectPaintStroke: id => set({ selectedPaintStrokeId: id }),
      updateAutopaint: settings => set(s => ({ paint: { ...s.paint, autopaint: normalizeAutopaint({ ...s.paint.autopaint, ...settings }) } })),
      updatePaintTool: settings => set(s => ({ paintTool: normalizePaintSettings({ ...s.paintTool, ...settings }) })),
      updatePaintStroke: (id, updates) => set(s => ({ paint: { ...s.paint,
        strokes: s.paint.strokes.map(stroke => stroke.id === id ? { ...stroke, ...updates, ...normalizePaintSettings({ ...stroke, ...updates }) } : stroke)
      } })),
      commitPaintStroke: stroke => set(s => ({ paint: { ...s.paint, strokes: [...s.paint.strokes, { ...stroke, replay: false }] }, paintDraft: null })),
      deletePaintStroke: id => set(s => {
        const strokes = s.paint.strokes.filter(stroke => stroke.id !== id);
        return { paint: { ...s.paint, strokes, assets: s.paint.assets.filter(a => !a.retired || strokes.some(stroke => stroke.assetId === a.id)) },
          selectedPaintStrokeId: s.selectedPaintStrokeId === id ? null : s.selectedPaintStrokeId };
      }),
      clearPaintStrokes: () => set(s => s.paint.strokes.length ? {
        paint: { ...s.paint, strokes: [], assets: s.paint.assets.filter(a => !a.retired) },
        selectedPaintStrokeId: null
      } : s),
      reorderPaintStroke: (id, overId) => set(s => ({ paint: { ...s.paint, strokes: reorder(s.paint.strokes, id, overId) } })),
      restartPaint: epoch => set({ paintEpoch: epoch }),
      setPaintDraft: draft => set({ paintDraft: draft }),
      layers: [],
      polygonLayers: [INITIAL_POLYGON],
      mesh3dLayers: [],
      camera3d: { ...DEFAULT_CAMERA3D },
      flythroughAssets: [],
      flythrough: { ...DEFAULT_FLYTHROUGH },
      gridAssets: [],
      grid: normalizeGrid(DEFAULT_GRID),
      glitchAssets: [],
      glitch: normalizeGlitch(DEFAULT_GLITCH),
      ringsAssets: [],
      rings: { ...DEFAULT_RINGS },
      kaleidoAssets: [],
      kaleido: normalizeKaleido(DEFAULT_KALEIDO),
      tunnelAssets: [],
      tunnel: { ...DEFAULT_TUNNEL, palette: [...DEFAULT_TUNNEL.palette] },
      gifVoronoiAssets: [],
      gifVoronoi: { ...DEFAULT_GIF_VORONOI, palette: [...DEFAULT_GIF_VORONOI.palette] },
      landscapeTerrainAssets: [],
      landscapeSkySources: [],
      landscape: { ...DEFAULT_LANDSCAPE },
      canvasBg: '#000000',
      canvasAspect: DEFAULT_CANVAS_ASPECT,
      masterFx: { ...DEFAULT_MASTER_FX },
      appMode: 'symmetry',
      selectedLayerId: null,
      selectedPolygonId: INITIAL_POLYGON.id,
      selectedMesh3dId: null,
      selectedLandscapeSkySourceId: null,
      isDrawingPolygon: false,
      isBrushingPolygon: false,
      brushTool: { ...DEFAULT_BRUSH_TOOL },
      polygonUnderpainting: null,
      polygonTextureFolder: null,

      setAppMode: (mode) => set({ appMode: mode, isDrawingPolygon: false, isBrushingPolygon: false, paintDraft: null }),
      setCanvasBg: (color) => set({ canvasBg: color }),
      setCanvasAspect: (aspect) => set({ canvasAspect: aspect }),
      loadDocument: (doc) => set({
        paint: doc.paint ?? { ...EMPTY_PAINT, assets: [], strokes: [] },
        paintAssetId: doc.paint?.assets.find(a => !a.retired)?.id ?? null,
        selectedPaintStrokeId: null,
        paintDraft: null,
        paintEpoch: 0,
        layers: doc.layers,
        polygonLayers: doc.polygonLayers,
        mesh3dLayers: doc.mesh3dLayers ?? [],
        camera3d: doc.camera3d ? { ...DEFAULT_CAMERA3D, ...doc.camera3d } : { ...DEFAULT_CAMERA3D },
        flythroughAssets: doc.flythroughAssets ?? [],
        flythrough: doc.flythrough ? { ...DEFAULT_FLYTHROUGH, ...doc.flythrough } : { ...DEFAULT_FLYTHROUGH },
        gridAssets: doc.gridAssets ?? [],
        grid: normalizeGrid(doc.grid),
        glitchAssets: doc.glitchAssets ?? [],
        glitch: normalizeGlitch(doc.glitch),
        ringsAssets: doc.ringsAssets ?? [],
        rings: normalizeRings(doc.rings),
        kaleidoAssets: doc.kaleidoAssets ?? [],
        kaleido: normalizeKaleido(doc.kaleido),
        tunnelAssets: doc.tunnelAssets ?? [],
        tunnel: doc.tunnel
          ? { ...DEFAULT_TUNNEL, ...doc.tunnel, palette: [...(doc.tunnel.palette ?? DEFAULT_TUNNEL.palette)] }
          : { ...DEFAULT_TUNNEL, palette: [...DEFAULT_TUNNEL.palette] },
        gifVoronoiAssets: doc.gifVoronoiAssets ?? [],
        gifVoronoi: doc.gifVoronoi
          ? { ...DEFAULT_GIF_VORONOI, ...doc.gifVoronoi, palette: [...(doc.gifVoronoi.palette ?? DEFAULT_GIF_VORONOI.palette)] }
          : { ...DEFAULT_GIF_VORONOI, palette: [...DEFAULT_GIF_VORONOI.palette] },
        landscapeTerrainAssets: doc.landscapeTerrainAssets ?? [],
        landscapeSkySources: doc.landscapeSkySources ?? [],
        landscape: doc.landscape ? { ...DEFAULT_LANDSCAPE, ...doc.landscape } : { ...DEFAULT_LANDSCAPE },
        canvasBg: doc.canvasBg,
        canvasAspect: doc.canvasAspect,
        masterFx: doc.masterFx ? { ...DEFAULT_MASTER_FX, ...doc.masterFx } : { ...DEFAULT_MASTER_FX },
        selectedLayerId: null,
        selectedPolygonId: null,
        selectedMesh3dId: null,
        selectedLandscapeSkySourceId: null,
        isDrawingPolygon: false,
        isBrushingPolygon: false,
        polygonUnderpainting: replaceUnderpainting(get().polygonUnderpainting, null),
        polygonTextureFolder: (releaseTextureFolder(get().polygonTextureFolder, null), null)
      }),

      updateMasterFx: (updates) => set(s => ({
        masterFx: { ...s.masterFx, ...updates }
      })),
      applyFxPreset: (preset) => set(s => ({
        masterFx: { ...s.masterFx, ...preset }
      })),
      resetMasterFx: () => set({
        masterFx: { ...DEFAULT_MASTER_FX }
      }),

      addLayerFromFile: async (file, x = 0, y = 0) => {
        const url = URL.createObjectURL(file);
        const gifData = await parseGifFile(file);
        const newLayer: Layer = {
          id: crypto.randomUUID(),
          name: file.name,
          src: url,
          gifData: gifData || undefined,
          x, y,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          symmetry: 'none',
          radialSegments: 6,
          blendMode: 'screen',
          opacity: 1
        };
        set(s => ({ layers: [...s.layers, newLayer], selectedLayerId: newLayer.id }));
      },
      selectLayer: (id) => set({ selectedLayerId: id }),
      updateLayer: (id, updates) => set(s => ({
        layers: s.layers.map(l => l.id === id ? { ...l, ...updates } : l)
      })),
      deleteLayer: (id) => set(s => ({
        layers: s.layers.filter(l => l.id !== id),
        selectedLayerId: s.selectedLayerId === id ? null : s.selectedLayerId
      })),
      duplicateLayer: (id) => {
        const layer = get().layers.find(l => l.id === id);
        if (!layer) return;
        const clone: Layer = {
          ...layer,
          id: crypto.randomUUID(),
          name: `${layer.name} (Copy)`,
          x: layer.x + 40,
          y: layer.y + 40
        };
        set(s => ({ layers: [...s.layers, clone], selectedLayerId: clone.id }));
      },
      reorderLayers: (activeId, overId) => set(s => ({ layers: reorder(s.layers, activeId, overId) })),
      moveLayerUp: (id) => set(s => {
        const i = s.layers.findIndex(l => l.id === id);
        return i <= 0 ? s : { layers: swap(s.layers, i, i - 1) };
      }),
      moveLayerDown: (id) => set(s => {
        const i = s.layers.findIndex(l => l.id === id);
        return i === -1 || i >= s.layers.length - 1 ? s : { layers: swap(s.layers, i, i + 1) };
      }),

      addPresetPolygon: (type) => {
        const pts = createPresetPolygonPoints(type, 200);
        const newPoly = createNewPolygonLayer(
          `${type.charAt(0).toUpperCase() + type.slice(1)} ${get().polygonLayers.length + 1}`,
          pts,
          { textureScale: 0.5, strokeColor: '#818cf8', fillColor: '#6366f1', ...folderTextureForNewShape() }
        );
        set(s => ({ polygonLayers: [...s.polygonLayers, newPoly], selectedPolygonId: newPoly.id }));
      },
      uploadPolygonTexture: async (file) => {
        const url = URL.createObjectURL(file);
        const gifData = await parseGifFile(file);
        const selectedId = get().selectedPolygonId;
        if (selectedId) {
          set(s => ({
            polygonLayers: s.polygonLayers.map(p => p.id === selectedId
              ? { ...p, src: url, gifData: gifData || undefined }
              : p)
          }));
        } else {
          const newPoly = createNewPolygonLayer(
            file.name,
            createPresetPolygonPoints('hexagon', 220),
            { src: url, gifData: gifData || undefined, textureScale: 0.5, strokeColor: '#ffffff' }
          );
          set(s => ({ polygonLayers: [...s.polygonLayers, newPoly], selectedPolygonId: newPoly.id }));
        }
      },
      finishDrawingPolygon: (points) => {
        if (points.length < 3) return;
        const newPoly = createNewPolygonLayer(
          `Custom Polygon ${get().polygonLayers.length + 1}`,
          points,
          { textureScale: 0.5, strokeColor: '#c084fc', fillColor: '#8b5cf6', ...folderTextureForNewShape() }
        );
        set(s => ({
          polygonLayers: [...s.polygonLayers, newPoly],
          selectedPolygonId: newPoly.id,
          isDrawingPolygon: false
        }));
      },
      selectPolygon: (id) => set({ selectedPolygonId: id }),
      updatePolygon: (id, updates) => set(s => ({
        polygonLayers: s.polygonLayers.map(p => p.id === id ? { ...p, ...updates } : p)
      })),
      deletePolygon: (id) => set(s => ({
        polygonLayers: s.polygonLayers.filter(p => p.id !== id),
        selectedPolygonId: s.selectedPolygonId === id ? null : s.selectedPolygonId
      })),
      duplicatePolygon: (id) => {
        const poly = get().polygonLayers.find(p => p.id === id);
        if (!poly) return;
        const clone: PolygonLayer = {
          ...poly,
          id: crypto.randomUUID(),
          name: `${poly.name} (Copy)`,
          points: poly.points.map(pt => ({ x: pt.x + 30, y: pt.y + 30 }))
        };
        set(s => ({ polygonLayers: [...s.polygonLayers, clone], selectedPolygonId: clone.id }));
      },
      reorderPolygons: (activeId, overId) => set(s => ({ polygonLayers: reorder(s.polygonLayers, activeId, overId) })),
      movePolygonUp: (id) => set(s => {
        const i = s.polygonLayers.findIndex(p => p.id === id);
        return i <= 0 ? s : { polygonLayers: swap(s.polygonLayers, i, i - 1) };
      }),
      movePolygonDown: (id) => set(s => {
        const i = s.polygonLayers.findIndex(p => p.id === id);
        return i === -1 || i >= s.polygonLayers.length - 1 ? s : { polygonLayers: swap(s.polygonLayers, i, i + 1) };
      }),
      toggleDrawPolygon: () => set(s => ({ isDrawingPolygon: !s.isDrawingPolygon, isBrushingPolygon: false })),
      toggleBrushPolygon: () => set(s => ({ isBrushingPolygon: !s.isBrushingPolygon, isDrawingPolygon: false })),
      updateBrushTool: (updates) => set(s => ({ brushTool: { ...s.brushTool, ...updates } })),
      finishBrushStroke: ({ points, pressures }, seed) => {
        if (points.length === 0) return;
        const { brushTool, polygonLayers, selectedPolygonId } = get();
        const { smoothing, ...shapeSettings } = brushTool;
        void smoothing; // capture-only; already applied to the recorded points
        // Painting with the selected shape's texture lets consecutive strokes
        // share one GIF without re-uploading it for every stroke. A loaded
        // texture folder still wins for the GIF itself: every new shape draws
        // from it, while the rest of the look carries over.
        const source = polygonLayers.find(p => p.id === selectedPolygonId);
        const inherited: Partial<PolygonLayer> = source ? {
          src: source.src,
          gifData: source.gifData,
          gifSpeed: source.gifSpeed,
          textureTiling: source.textureTiling,
          textureScale: source.textureScale,
          textureRotation: source.textureRotation,
          textureOffsetX: source.textureOffsetX,
          textureOffsetY: source.textureOffsetY,
          opacity: source.opacity,
          blendMode: source.blendMode,
          fillColor: source.fillColor
        } : { textureScale: 0.5 };
        const newPoly = createNewPolygonLayer(
          `Brush Stroke ${polygonLayers.length + 1}`,
          points,
          {
            strokeColor: '#ffffff',
            ...inherited,
            ...folderTextureForNewShape(),
            brush: {
              ...shapeSettings,
              pressures,
              seed,
              drawOnDuration: 0,
              drawOnHold: 0
            }
          }
        );
        set(s => ({ polygonLayers: [...s.polygonLayers, newPoly], selectedPolygonId: newPoly.id }));
      },
      loadPolygonUnderpainting: (file) => {
        const previous = get().polygonUnderpainting;
        set({
          polygonUnderpainting: replaceUnderpainting(previous, {
            src: URL.createObjectURL(file),
            name: file.name,
            visible: true,
            opacity: previous?.opacity ?? DEFAULT_UNDERPAINTING_OPACITY
          })
        });
      },
      setPolygonUnderpainting: (underpainting) => set(s => ({
        polygonUnderpainting: replaceUnderpainting(s.polygonUnderpainting, underpainting)
      })),
      updatePolygonUnderpainting: (updates) => set(s => ({
        polygonUnderpainting: s.polygonUnderpainting ? { ...s.polygonUnderpainting, ...updates } : null
      })),
      loadPolygonTextureFolder: async (files, name) => {
        const assets = (await imageAssetsFromFiles(files)).map(({ id, name, src, gifData }) => ({ id, name, src, gifData }));
        if (assets.length === 0) return 0;
        get().setPolygonTextureFolder({ name: name ?? landscapeFolderName(files, 'Texture folder'), assets });
        return assets.length;
      },
      setPolygonTextureFolder: (folder) => {
        releaseTextureFolder(get().polygonTextureFolder, folder);
        set({ polygonTextureFolder: folder });
      },
      shufflePolygonTexture: (id) => {
        const { polygonLayers, polygonTextureFolder } = get();
        const poly = polygonLayers.find(p => p.id === id);
        const asset = poly && polygonTextureFolder && pickFolderTexture(polygonTextureFolder.assets, poly.src);
        if (asset) get().updatePolygon(id, { src: asset.src, gifData: asset.gifData });
      },

      addMesh3dPreset: (primitive) => {
        const name = createMesh3dPresetName(primitive, get().mesh3dLayers.length);
        const newMesh = createMesh3dLayer(name, primitive);
        set(s => ({ mesh3dLayers: [...s.mesh3dLayers, newMesh], selectedMesh3dId: newMesh.id }));
      },
      uploadMesh3dTexture: async (file) => {
        const url = URL.createObjectURL(file);
        const gifData = await parseGifFile(file);
        const selectedId = get().selectedMesh3dId;
        if (selectedId) {
          set(s => ({
            mesh3dLayers: s.mesh3dLayers.map(m => m.id === selectedId
              ? { ...m, src: url, gifData: gifData || undefined }
              : m)
          }));
        } else {
          const newMesh = createMesh3dLayer(file.name, 'plane', { src: url, gifData: gifData || undefined });
          set(s => ({ mesh3dLayers: [...s.mesh3dLayers, newMesh], selectedMesh3dId: newMesh.id }));
        }
      },
      selectMesh3d: (id) => set({ selectedMesh3dId: id }),
      updateMesh3d: (id, updates) => set(s => ({
        mesh3dLayers: s.mesh3dLayers.map(m => m.id === id ? { ...m, ...updates } : m)
      })),
      deleteMesh3d: (id) => set(s => ({
        mesh3dLayers: s.mesh3dLayers.filter(m => m.id !== id),
        selectedMesh3dId: s.selectedMesh3dId === id ? null : s.selectedMesh3dId
      })),
      duplicateMesh3d: (id) => {
        const mesh = get().mesh3dLayers.find(m => m.id === id);
        if (!mesh) return;
        const clone: Mesh3dLayer = {
          ...mesh,
          id: crypto.randomUUID(),
          name: `${mesh.name} (Copy)`,
          x: mesh.x + 40,
          y: mesh.y + 40
        };
        set(s => ({ mesh3dLayers: [...s.mesh3dLayers, clone], selectedMesh3dId: clone.id }));
      },
      reorderMesh3d: (activeId, overId) => set(s => ({ mesh3dLayers: reorder(s.mesh3dLayers, activeId, overId) })),
      moveMesh3dUp: (id) => set(s => {
        const i = s.mesh3dLayers.findIndex(m => m.id === id);
        return i <= 0 ? s : { mesh3dLayers: swap(s.mesh3dLayers, i, i - 1) };
      }),
      moveMesh3dDown: (id) => set(s => {
        const i = s.mesh3dLayers.findIndex(m => m.id === id);
        return i === -1 || i >= s.mesh3dLayers.length - 1 ? s : { mesh3dLayers: swap(s.mesh3dLayers, i, i + 1) };
      }),
      updateCamera3d: (updates) => set(s => ({ camera3d: { ...s.camera3d, ...updates } })),

      replaceFlythroughAssets: async (files) => {
        const gifs = files.filter(file => file.type === 'image/gif' || file.name.toLowerCase().endsWith('.gif'));
        const assets = await Promise.all(gifs.map(async (file): Promise<FlythroughAsset> => {
          const gifData = await parseGifFile(file);
          let width = gifData?.width;
          let height = gifData?.height;
          if (!width || !height) {
            try {
              const bitmap = await createImageBitmap(file);
              width = bitmap.width;
              height = bitmap.height;
              bitmap.close();
            } catch {
              // The renderer can still load the object URL; square is the
              // narrow fallback only when the platform cannot inspect it.
            }
          }
          return {
            id: crypto.randomUUID(),
            name: file.name,
            src: URL.createObjectURL(file),
            gifData: gifData || undefined,
            width,
            height
          };
        }));
        set({ flythroughAssets: assets });
      },
      removeFlythroughAsset: (id) => set(s => {
        // Keep the source alive while zundo can still restore this document
        // entry. GPU textures are released immediately by the mode renderer.
        return { flythroughAssets: s.flythroughAssets.filter(item => item.id !== id) };
      }),
      clearFlythroughAssets: () => set({ flythroughAssets: [] }),
      updateFlythrough: (updates) => set(s => ({ flythrough: { ...s.flythrough, ...updates } })),
      reseedFlythrough: () => set(s => ({
        flythrough: { ...s.flythrough, seed: (s.flythrough.seed + 1) % 100000 }
      })),

      replaceGridAssets: async files => set({ gridAssets: await loadGridAssets(files) }),
      addGridAssets: async files => {
        const assets = await loadGridAssets(files);
        set(s => ({ gridAssets: [...s.gridAssets, ...assets] }));
      },
      removeGridAsset: id => set(s => ({ gridAssets: s.gridAssets.filter(asset => asset.id !== id) })),
      clearGridAssets: () => set({ gridAssets: [] }),
      reorderGridAssets: (activeId, overId) => set(s => ({ gridAssets: reorder(s.gridAssets, activeId, overId) })),
      updateGrid: updates => set(s => ({ grid: normalizeGrid({ ...s.grid, ...updates }) })),

      replaceGlitchAssets: async files => set({ glitchAssets: await loadAnimatedGifAssets(files) }),
      addGlitchAssets: async files => {
        const assets = await loadAnimatedGifAssets(files);
        set(s => ({ glitchAssets: [...s.glitchAssets, ...assets] }));
      },
      removeGlitchAsset: id => set(s => ({ glitchAssets: s.glitchAssets.filter(asset => asset.id !== id) })),
      clearGlitchAssets: () => set({ glitchAssets: [] }),
      reorderGlitchAssets: (activeId, overId) => set(s => ({ glitchAssets: reorder(s.glitchAssets, activeId, overId) })),
      updateGlitch: updates => set(s => ({ glitch: normalizeGlitch({ ...s.glitch, ...updates }) })),

      replaceRingsAssets: async (files) => set({ ringsAssets: await imageAssetsFromFiles(files) }),
      addRingsAssets: async (files) => {
        const assets = await imageAssetsFromFiles(files);
        set(s => ({ ringsAssets: [...s.ringsAssets, ...assets] }));
      },
      removeRingsAsset: (id) => set(s => ({
        ringsAssets: s.ringsAssets.filter(asset => asset.id !== id)
      })),
      clearRingsAssets: () => set({ ringsAssets: [] }),
      reorderRingsAssets: (activeId, overId) => set(s => ({
        ringsAssets: reorder(s.ringsAssets, activeId, overId)
      })),
      updateRings: (updates) => set(s => ({
        rings: normalizeRings({ ...s.rings, ...updates })
      })),
      reseedRings: () => set(s => ({
        rings: { ...s.rings, seed: (s.rings.seed + 1) % 100000 }
      })),

      replaceKaleidoAssets: async (files) => set({ kaleidoAssets: await kaleidoAssetsFromFiles(files) }),
      addKaleidoAssets: async (files) => {
        const assets = await kaleidoAssetsFromFiles(files);
        set(s => ({ kaleidoAssets: [...s.kaleidoAssets, ...assets] }));
      },
      removeKaleidoAsset: (id) => set(s => ({
        kaleidoAssets: s.kaleidoAssets.filter(asset => asset.id !== id)
      })),
      clearKaleidoAssets: () => set({ kaleidoAssets: [] }),
      reorderKaleidoAssets: (activeId, overId) => set(s => ({
        kaleidoAssets: reorder(s.kaleidoAssets, activeId, overId)
      })),
      updateKaleido: (updates) => set(s => ({
        kaleido: normalizeKaleido({ ...s.kaleido, ...updates })
      })),
      reseedKaleido: () => set(s => ({
        kaleido: { ...s.kaleido, seed: (s.kaleido.seed + 1) % 100000 }
      })),

      replaceTunnelAssets: async (files) => set({ tunnelAssets: await imageAssetsFromFiles(files) }),
      addTunnelAssets: async (files) => {
        const assets = await imageAssetsFromFiles(files);
        set(s => ({ tunnelAssets: [...s.tunnelAssets, ...assets] }));
      },
      removeTunnelAsset: (id) => set(s => ({
        tunnelAssets: s.tunnelAssets.filter(asset => asset.id !== id)
      })),
      clearTunnelAssets: () => set({ tunnelAssets: [] }),
      reorderTunnelAssets: (activeId, overId) => set(s => ({
        tunnelAssets: reorder(s.tunnelAssets, activeId, overId)
      })),
      updateTunnel: (updates) => set(s => ({
        tunnel: { ...s.tunnel, ...updates }
      })),
      reseedTunnel: () => set(s => ({
        tunnel: { ...s.tunnel, seed: (s.tunnel.seed + 1) % 100000 }
      })),

      replaceGifVoronoiAssets: async (files) => set({ gifVoronoiAssets: await gifVoronoiAssetsFromFiles(files) }),
      addGifVoronoiAssets: async (files) => {
        const assets = await gifVoronoiAssetsFromFiles(files);
        set(s => ({ gifVoronoiAssets: [...s.gifVoronoiAssets, ...assets] }));
      },
      removeGifVoronoiAsset: (id) => set(s => ({
        gifVoronoiAssets: s.gifVoronoiAssets.filter(asset => asset.id !== id)
      })),
      clearGifVoronoiAssets: () => set({ gifVoronoiAssets: [] }),
      reorderGifVoronoiAssets: (activeId, overId) => set(s => ({
        gifVoronoiAssets: reorder(s.gifVoronoiAssets, activeId, overId)
      })),
      updateGifVoronoi: (updates) => set(s => ({
        gifVoronoi: { ...s.gifVoronoi, ...updates }
      })),
      reseedGifVoronoi: () => set(s => ({
        gifVoronoi: { ...s.gifVoronoi, seed: (s.gifVoronoi.seed + 1) % 100000 }
      })),

      replaceLandscapeTerrainAssets: async (files) => set({
        landscapeTerrainAssets: await landscapeAssetsFromFiles(files)
      }),
      clearLandscapeTerrainAssets: () => set({ landscapeTerrainAssets: [] }),
      addLandscapeSkySource: async (files, name) => {
        const assets = await landscapeAssetsFromFiles(files);
        if (assets.length === 0) return;
        const source: LandscapeSkySource = {
          id: crypto.randomUUID(),
          name: name ?? landscapeFolderName(files, `Sky source ${get().landscapeSkySources.length + 1}`),
          assets,
          textureScale: 1,
          textureOffsetX: 0,
          textureOffsetY: 0,
          textureRotation: 0,
          gifSpeed: 1
        };
        set(s => ({
          landscapeSkySources: [...s.landscapeSkySources, source],
          selectedLandscapeSkySourceId: source.id
        }));
      },
      replaceLandscapeSkySource: async (id, files, name) => {
        const assets = await landscapeAssetsFromFiles(files);
        if (assets.length === 0) return;
        set(s => ({
          landscapeSkySources: s.landscapeSkySources.map(source => source.id === id
            ? { ...source, name: name ?? landscapeFolderName(files, source.name), assets }
            : source)
        }));
      },
      removeLandscapeSkySource: (id) => set(s => ({
        landscapeSkySources: s.landscapeSkySources.filter(source => source.id !== id),
        selectedLandscapeSkySourceId: s.selectedLandscapeSkySourceId === id ? null : s.selectedLandscapeSkySourceId
      })),
      selectLandscapeSkySource: (id) => set({ selectedLandscapeSkySourceId: id }),
      updateLandscapeSkySource: (id, updates) => set(s => ({
        landscapeSkySources: s.landscapeSkySources.map(source => source.id === id ? { ...source, ...updates } : source)
      })),
      updateLandscape: (updates) => set(s => ({ landscape: { ...s.landscape, ...updates } })),
      reseedLandscape: () => set(s => ({
        landscape: { ...s.landscape, seed: (s.landscape.seed + 1) % 100000 }
      }))
    }),
    {
      // Undo history tracks the document only — selection, mode, and drawing
      // state stay outside so undo never "jumps" the UI around.
      partialize: (s) => ({
        paint: s.paint,
        layers: s.layers,
        polygonLayers: s.polygonLayers,
        mesh3dLayers: s.mesh3dLayers,
        camera3d: s.camera3d,
        flythroughAssets: s.flythroughAssets,
        flythrough: s.flythrough,
        gridAssets: s.gridAssets,
        grid: s.grid,
        glitchAssets: s.glitchAssets,
        glitch: s.glitch,
        ringsAssets: s.ringsAssets,
        rings: s.rings,
        kaleidoAssets: s.kaleidoAssets,
        kaleido: s.kaleido,
        tunnelAssets: s.tunnelAssets,
        tunnel: s.tunnel,
        gifVoronoiAssets: s.gifVoronoiAssets,
        gifVoronoi: s.gifVoronoi,
        landscapeTerrainAssets: s.landscapeTerrainAssets,
        landscapeSkySources: s.landscapeSkySources,
        landscape: s.landscape,
        canvasBg: s.canvasBg,
        canvasAspect: s.canvasAspect,
        masterFx: s.masterFx
      }),
      equality: (a, b) =>
        a.paint === b.paint && a.layers === b.layers && a.polygonLayers === b.polygonLayers && a.mesh3dLayers === b.mesh3dLayers
        && a.camera3d === b.camera3d && a.flythroughAssets === b.flythroughAssets
        && a.flythrough === b.flythrough && a.tunnelAssets === b.tunnelAssets
        && a.grid === b.grid && a.gridAssets === b.gridAssets
        && a.glitch === b.glitch && a.glitchAssets === b.glitchAssets
        && a.rings === b.rings && a.ringsAssets === b.ringsAssets
        && a.kaleido === b.kaleido && a.kaleidoAssets === b.kaleidoAssets
        && a.tunnel === b.tunnel && a.gifVoronoiAssets === b.gifVoronoiAssets
        && a.gifVoronoi === b.gifVoronoi && a.landscapeTerrainAssets === b.landscapeTerrainAssets
        && a.landscapeSkySources === b.landscapeSkySources && a.landscape === b.landscape
        && a.canvasBg === b.canvasBg && a.canvasAspect === b.canvasAspect && a.masterFx === b.masterFx,
      limit: 100,
      // Coalesce rapid bursts (slider scrubs) into few history entries.
      handleSet: (handleSet) => {
        let lastTime = 0;
        let scrub: { key: string; config: KaleidoConfig; time: number } | undefined;
        return (state, replace, currentState) => {
          const now = Date.now();
          // Completed gestures and stack/library operations remain separate undo steps.
          const previousPaint = typeof state === 'function' ? undefined : state.paint;
          const paintStructureChanged = previousPaint?.strokes.map(stroke => stroke.id).join(',') !== currentState.paint?.strokes.map(stroke => stroke.id).join(',')
            || previousPaint?.assets !== currentState.paint?.assets;
          const paintDiscreteChanged = previousPaint?.strokes.some((stroke, index) => {
            const current = currentState.paint?.strokes[index];
            return current && (stroke.hidden !== current.hidden || stroke.assetId !== current.assetId
              || stroke.replay !== current.replay || stroke.constantSpeed !== current.constantSpeed
              || stroke.pattern !== current.pattern || stroke.direction !== current.direction);
          });
          const autoDiscreteChanged = previousPaint?.autopaint?.enabled !== currentState.paint?.autopaint?.enabled
            || previousPaint?.autopaint?.gesture !== currentState.paint?.autopaint?.gesture
            || previousPaint?.autopaint?.seed !== currentState.paint?.autopaint?.seed
            || previousPaint?.autopaint?.brush.pattern !== currentState.paint?.autopaint?.brush.pattern;
          // Keep successive edits of one Kaleido slider together, even
          // during a long scrub. A discrete edit or undo breaks the chain.
          if (typeof state !== 'function' && state.kaleido && currentState.kaleido
            && (state.kaleido !== currentState.kaleido || state.kaleidoAssets !== currentState.kaleidoAssets)) {
            const before = state.kaleido;
            const after = currentState.kaleido;
            const changes: (keyof KaleidoConfig)[] = [];
            let field: keyof KaleidoConfig;
            for (field in before) if (before[field] !== after[field]) changes.push(field);
            const key = changes[0];
            const continuous = changes.length === 1 && typeof after[key] === 'number'
              && state.kaleidoAssets === currentState.kaleidoAssets;
            const merge = continuous && scrub?.config === before && scrub.key === key && now - scrub.time < 350;
            scrub = continuous ? { key, config: after, time: now } : undefined;
            if (!merge) handleSet(state, replace);
            lastTime = 0;
            return;
          }
          scrub = undefined;
          if (autoDiscreteChanged || paintStructureChanged || paintDiscreteChanged || now - lastTime >= 350) {
            lastTime = now;
            handleSet(state, replace);
          }
        };
      }
    }
  )
);

export function getDocumentSnapshot(): DocumentState {
  const { paint, layers, polygonLayers, mesh3dLayers, camera3d, flythroughAssets, flythrough, gridAssets, grid, glitchAssets, glitch, ringsAssets, rings, kaleidoAssets, kaleido, tunnelAssets, tunnel, gifVoronoiAssets, gifVoronoi, landscapeTerrainAssets, landscapeSkySources, landscape, canvasBg, canvasAspect, masterFx } = useStore.getState();
  return { paint, layers, polygonLayers, mesh3dLayers, camera3d, flythroughAssets, flythrough, gridAssets, grid, glitchAssets, glitch, ringsAssets, rings, kaleidoAssets, kaleido, tunnelAssets, tunnel, gifVoronoiAssets, gifVoronoi, landscapeTerrainAssets, landscapeSkySources, landscape, canvasBg, canvasAspect, masterFx };
}

export const undo = () => useStore.temporal.getState().undo();
export const redo = () => useStore.temporal.getState().redo();
export const pauseHistory = () => useStore.temporal.getState().pause();
export const resumeHistory = () => useStore.temporal.getState().resume();
export const clearHistory = () => useStore.temporal.getState().clear();

// Exposed for headless smoke tests and console debugging only.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  Object.assign(window as object, { __store: useStore, __undo: undo, __redo: redo });
}

const ringsResources = createRingsResourceTracker();
let ringsSweepQueued = false;
function scheduleRingsResourceSweep() {
  if (ringsSweepQueued) return;
  ringsSweepQueued = true;
  // zundo records history after the document notification, so inspect it once
  // this mutation has finished rather than closing an asset that undo needs.
  queueMicrotask(() => {
    ringsSweepQueued = false;
    const history = useStore.temporal.getState();
    ringsResources.sweep([useStore.getState(), ...history.pastStates, ...history.futureStates]);
  });
}
const stopRingsTracking = useStore.subscribe((state, previous) => {
  if (state.ringsAssets === previous.ringsAssets && state.kaleidoAssets === previous.kaleidoAssets && state.gridAssets === previous.gridAssets && state.glitchAssets === previous.glitchAssets && state.paint.assets === previous.paint.assets) return;
  ringsResources.remember(previous.paint.assets);
  ringsResources.remember(state.paint.assets);
  ringsResources.remember(previous.gridAssets);
  ringsResources.remember(state.gridAssets);
  ringsResources.remember(previous.glitchAssets);
  ringsResources.remember(state.glitchAssets);
  ringsResources.remember(previous.ringsAssets);
  ringsResources.remember(state.ringsAssets);
  ringsResources.remember(previous.kaleidoAssets);
  ringsResources.remember(state.kaleidoAssets);
  scheduleRingsResourceSweep();
});
const stopRingsHistoryTracking = useStore.temporal.subscribe(scheduleRingsResourceSweep);
if (import.meta.hot) import.meta.hot.dispose(() => {
  stopRingsTracking();
  stopRingsHistoryTracking();
});
