import { decodeKaleidoStills } from '../modes/kaleido/assets';
import { restorePaint, type SerializedPaint } from '../modes/paint/project';
import { normalizeGrid, GridAsset, GridConfig } from '../modes/grid/model';
import { normalizeGlitch, GlitchAsset, GlitchConfig } from '../modes/glitch/model';
import { normalizeRings, RingsAsset, RingsConfig } from '../modes/rings/model';
import { KALEIDO_COLLAGE_DEFAULTS, normalizeKaleido, withoutKaleidoMotion, KaleidoAsset, KaleidoConfig } from '../modes/kaleido/model';
import { DocumentState, clearHistory, getDocumentSnapshot, useStore } from '../store';
import { saveBlob } from './native';
import { CanvasAspect, DEFAULT_CANVAS_ASPECT, isCanvasAspect } from './canvasSize';
import {
  AppMode,
  Camera3dConfig,
  DEFAULT_BRUSH_TOOL,
  DEFAULT_CAMERA3D,
  DEFAULT_FLYTHROUGH,
  DEFAULT_GIF_VORONOI,
  DEFAULT_LANDSCAPE,
  DEFAULT_MASTER_FX,
  DEFAULT_TUNNEL,
  DEFAULT_TUNNEL_SCALE_MOTION,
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
  PolygonLayer,
  PolygonTextureFolder,
  PolygonUnderpainting,
  TunnelAsset,
  TunnelConfig
} from '../types';
import { parseGifFile } from './gifUtils';
import { normalizePolygonBrush } from './brushStroke';

// .slapchop project file: the document state as JSON, with every image/GIF
// embedded as a data URL so a project is a single self-contained file.

interface ProjectAsset {
  name: string;
  type: string;
  dataUrl: string;
}

type SerializedLayer = Omit<Layer, 'src' | 'gifData'> & { assetId: string };
type SerializedPolygon = Omit<PolygonLayer, 'src' | 'gifData'> & { assetId?: string };
type SerializedMesh3d = Omit<Mesh3dLayer, 'src' | 'gifData'> & { assetId?: string };
type SerializedFlythroughAsset = Omit<FlythroughAsset, 'src' | 'gifData'> & { assetId: string };
type SerializedTunnelAsset = Omit<TunnelAsset, 'src' | 'gifData'> & { assetId: string };
type SerializedGifVoronoiAsset = Omit<GifVoronoiAsset, 'src' | 'gifData'> & { assetId: string };
type SerializedLandscapeAsset = Omit<LandscapeAsset, 'src' | 'gifData'> & { assetId: string };
type SerializedLandscapeSkySource = Omit<LandscapeSkySource, 'assets'> & { assets: SerializedLandscapeAsset[] };

interface ProjectFileV1 {
  app: 'slapchop';
  version: 1;
  savedAt: string;
  canvasBg: string;
  masterFx?: MasterFxConfig;
  layers: SerializedLayer[];
  polygonLayers: SerializedPolygon[];
  assets: Record<string, ProjectAsset>;
}

// V2 adds 3D Mesh Mode's layers and camera. Reading a V1 file simply treats
// it as a workspace with an empty mesh3dLayers array and the default camera — no
// migration step needed since the new fields are purely additive.
interface ProjectFileV2 {
  app: 'slapchop';
  version: 2;
  savedAt: string;
  canvasBg: string;
  masterFx?: MasterFxConfig;
  layers: SerializedLayer[];
  polygonLayers: SerializedPolygon[];
  mesh3dLayers: SerializedMesh3d[];
  camera3d?: Camera3dConfig;
  assets: Record<string, ProjectAsset>;
}

// V3 adds GIF Flythrough's source library and scene configuration. Folder
// paths are intentionally not persisted; every GIF is embedded like the
// assets in the other modes so projects remain local and self-contained.
interface ProjectFileV3 {
  app: 'slapchop';
  version: 3;
  savedAt: string;
  canvasBg: string;
  masterFx?: MasterFxConfig;
  layers: SerializedLayer[];
  polygonLayers: SerializedPolygon[];
  mesh3dLayers: SerializedMesh3d[];
  camera3d?: Camera3dConfig;
  flythroughAssets: SerializedFlythroughAsset[];
  flythrough?: FlythroughConfig;
  assets: Record<string, ProjectAsset>;
}

// V4 adds GIF Tunnel's ordered mixed image/GIF wallpaper library and its
// independently owned procedural configuration.
interface ProjectFileV4 {
  app: 'slapchop';
  version: 4;
  savedAt: string;
  canvasBg: string;
  masterFx?: MasterFxConfig;
  layers: SerializedLayer[];
  polygonLayers: SerializedPolygon[];
  mesh3dLayers: SerializedMesh3d[];
  camera3d?: Camera3dConfig;
  flythroughAssets: SerializedFlythroughAsset[];
  flythrough?: FlythroughConfig;
  tunnelAssets: SerializedTunnelAsset[];
  tunnel?: TunnelConfig;
  assets: Record<string, ProjectAsset>;
}

// V5 adds the flat GIF Voronoi library and its mode-owned mosaic controls.
interface ProjectFileV5 {
  app: 'slapchop';
  version: 5;
  savedAt: string;
  canvasBg: string;
  masterFx?: MasterFxConfig;
  layers: SerializedLayer[];
  polygonLayers: SerializedPolygon[];
  mesh3dLayers: SerializedMesh3d[];
  camera3d?: Camera3dConfig;
  flythroughAssets: SerializedFlythroughAsset[];
  flythrough?: FlythroughConfig;
  tunnelAssets: SerializedTunnelAsset[];
  tunnel?: TunnelConfig;
  gifVoronoiAssets: SerializedGifVoronoiAsset[];
  gifVoronoi?: GifVoronoiConfig;
  assets: Record<string, ProjectAsset>;
}

// V6 adds the flyover landscape's terrain library, independent sky-folder
// sources, and mode-owned procedural scene configuration.
interface ProjectFileV6 {
  app: 'slapchop';
  version: 6;
  savedAt: string;
  canvasBg: string;
  masterFx?: MasterFxConfig;
  layers: SerializedLayer[];
  polygonLayers: SerializedPolygon[];
  mesh3dLayers: SerializedMesh3d[];
  camera3d?: Camera3dConfig;
  flythroughAssets: SerializedFlythroughAsset[];
  flythrough?: FlythroughConfig;
  tunnelAssets: SerializedTunnelAsset[];
  tunnel?: TunnelConfig;
  gifVoronoiAssets: SerializedGifVoronoiAsset[];
  gifVoronoi?: GifVoronoiConfig;
  landscapeTerrainAssets: SerializedLandscapeAsset[];
  landscapeSkySources: SerializedLandscapeSkySource[];
  landscape?: LandscapeConfig;
  assets: Record<string, ProjectAsset>;
}

type SerializedPolygonUnderpainting = Omit<PolygonUnderpainting, 'src'> & { assetId: string };
type SerializedPolygonTextureFolder = Omit<PolygonTextureFolder, 'assets'> & {
  assets: { id: string; name: string; assetId: string }[];
};

// V7 adds GIF Rings; versions 1–6 open with an empty ring library.
// `polygonUnderpainting` was added later as an optional V7 field rather than a
// version bump: it is editor-only (never rendered or exported), so a build
// that ignores it still opens the file with identical output.
interface ProjectFileV7 extends Omit<ProjectFileV6, 'version'> {
  version: 7;
  ringsAssets: (Omit<RingsAsset, 'src' | 'gifData'> & { assetId: string })[];
  rings: RingsConfig;
  polygonUnderpainting?: SerializedPolygonUnderpainting;
}

// V8 adds brush-painted Tiled GIF shapes (`PolygonLayer.brush`). A brush
// polygon's `points` are an open centerline, which a V7 reader would fill as a
// closed outline, so older builds must refuse the file rather than misrender
// it. The payload shape is otherwise identical to V7.
//
// `polygonTextureFolder` is an optional V8 field for the same reason as the
// underpainting: it only feeds new shapes, and every shape already embeds its
// own texture, so a build that ignores it renders the file identically.
interface ProjectFileV8 extends Omit<ProjectFileV7, 'version'> {
  version: 8;
  polygonTextureFolder?: SerializedPolygonTextureFolder;
}

// V9 embeds GIF Grid's independent library and elastic layout.
interface ProjectFileV9 extends Omit<ProjectFileV8, 'version'> {
  version: 9;
  gridAssets: (Omit<GridAsset, 'src' | 'gifData'> & { assetId: string })[];
  grid: Omit<GridConfig, 'motionPattern' | 'drift' | 'directional' | 'ripple'>;
}

// V10 adds Organic Drift; older builds must not silently render it as axis waves.
interface ProjectFileV10 extends Omit<ProjectFileV9, 'version' | 'grid'> {
  version: 10;
  grid: Omit<GridConfig, 'motionPattern' | 'directional' | 'ripple'> & { motionPattern: 'waves' | 'organic' };
}

// V11 adds shared-corner deformation and field motion for GIF Grid.
interface ProjectFileV11 extends Omit<ProjectFileV10, 'version' | 'grid'> {
  version: 11;
  grid: GridConfig;
}

interface ProjectFileV12 extends Omit<ProjectFileV11, 'version'> {
  version: 12;
  paint: SerializedPaint;
}

// V13 adds GIF Tunnel's animated wallpaper scale and GIF Rings' animated card
// size and rotation offset; older builds must not silently render without them.
interface ProjectFileV13 extends Omit<ProjectFileV12, 'version'> {
  version: 13;
}

// V14 adds GIF Rings' per-card position noise; V13 builds would drop it silently.
interface ProjectFileV14 extends Omit<ProjectFileV13, 'version'> {
  version: 14;
}

// V15 adds the canvas aspect preset. V14 builds would render a landscape or
// square document into the portrait frame, so the version must change.
interface ProjectFileV15 extends Omit<ProjectFileV14, 'version'> {
  version: 15;
  canvasAspect: CanvasAspect;
  // Optional editor hint: the mode that was active when saved. It changes no
  // rendered content, so it needs no version bump; builds that predate it
  // ignore it, and files without it open in the current mode.
  appMode?: AppMode;
}

// V16 adds GIF Glitch's source library and datamosh collage configuration.
interface ProjectFileV16 extends Omit<ProjectFileV15, 'version'> {
  version: 16;
  glitchAssets: { id: string; name: string; assetId: string }[];
  glitch: GlitchConfig;
}

// V17 adds GIF Rings' Z stacking inversion; V16 builds would drop it silently.
interface ProjectFileV17 extends Omit<ProjectFileV16, 'version'> {
  version: 17;
}

// V18 adds GIF Rings' animated curve, camera offset, vanishing point, and camera rotation/roll speed.
interface ProjectFileV18 extends Omit<ProjectFileV17, 'version'> {
  version: 18;
}

// V19 adds GIF Kaleidoscope's source library and feedback configuration.
interface ProjectFileV19 extends Omit<ProjectFileV18, 'version'> {
  version: 19;
  kaleidoAssets: { id: string; name: string; assetId: string }[];
  kaleido: KaleidoConfig;
}

// V20 adds GIF Kaleidoscope's seeded motion oscillators (bloom, swirl, orbit).
interface ProjectFileV20 extends Omit<ProjectFileV19, 'version'> {
  version: 20;
}

// V21 separates whole radial stamps from folded feedback.
interface ProjectFileV21 extends Omit<ProjectFileV20, 'version'> {
  version: 21;
}

const APP_MODES: Record<AppMode, true> = {
  symmetry: true,
  polygon: true,
  '3d': true,
  flythrough: true,
  tunnel: true,
  'gif-voronoi': true,
  landscape: true,
  rings: true,
  'gif-grid': true,
  'gif-paint': true,
  'gif-glitch': true,
  'gif-kaleido': true
};

/**
 * Mode to switch to after opening a project, or null to stay in the current
 * mode. Untrusted input: only V15+ files carry the hint, and an unrecognized
 * value (for example, a mode from a newer build) is ignored rather than
 * rejecting a file whose document content is otherwise valid.
 */
export function restoreProjectAppMode(payload: { version: number; appMode?: unknown }): AppMode | null {
  const mode = payload.version >= 15 ? payload.appMode : undefined;
  return typeof mode === 'string' && Object.hasOwn(APP_MODES, mode) ? mode as AppMode : null;
}

type ProjectFile = ProjectFileV1 | ProjectFileV2 | ProjectFileV3 | ProjectFileV4 | ProjectFileV5 | ProjectFileV6 | ProjectFileV7 | ProjectFileV8 | ProjectFileV9 | ProjectFileV10 | ProjectFileV11 | ProjectFileV12 | ProjectFileV13 | ProjectFileV14 | ProjectFileV15 | ProjectFileV16 | ProjectFileV17 | ProjectFileV18 | ProjectFileV19 | ProjectFileV20 | ProjectFileV21;
type MaterializedAsset = { src: string; gifData?: Layer['gifData'] };

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export async function createProjectBlob(): Promise<Blob> {
  const doc = getDocumentSnapshot();
  const assets: Record<string, ProjectAsset> = {};
  const srcToAssetId = new Map<string, string>();

  async function assetIdFor(src: string, name: string): Promise<string> {
    const existing = srcToAssetId.get(src);
    if (existing) return existing;
    // Parallel source slots can share a URL. Reserve its ID before the first
    // await so the enclosing Promise.all waits for just one embedded copy.
    const id = crypto.randomUUID();
    srcToAssetId.set(src, id);
    const blob = await (await fetch(src)).blob();
    assets[id] = { name, type: blob.type || 'application/octet-stream', dataUrl: await blobToDataUrl(blob) };
    return id;
  }

  const layers: SerializedLayer[] = [];
  for (const layer of doc.layers) {
    const { src, gifData, ...rest } = layer;
    void gifData; // decoded frames are rebuilt from the asset on load
    layers.push({ ...rest, assetId: await assetIdFor(src, layer.name) });
  }

  const polygonLayers: SerializedPolygon[] = [];
  for (const poly of doc.polygonLayers) {
    const { src, gifData, ...rest } = poly;
    void gifData;
    polygonLayers.push({
      ...rest,
      assetId: src ? await assetIdFor(src, poly.name) : undefined
    });
  }

  const mesh3dLayers: SerializedMesh3d[] = [];
  for (const mesh of doc.mesh3dLayers) {
    const { src, gifData, ...rest } = mesh;
    void gifData;
    mesh3dLayers.push({
      ...rest,
      assetId: src ? await assetIdFor(src, mesh.name) : undefined
    });
  }

  const flythroughAssets: SerializedFlythroughAsset[] = [];
  for (const source of doc.flythroughAssets) {
    const { src, gifData, ...rest } = source;
    void gifData;
    flythroughAssets.push({
      ...rest,
      assetId: await assetIdFor(src, source.name)
    });
  }

  const tunnelAssets: SerializedTunnelAsset[] = [];
  for (const source of doc.tunnelAssets) {
    const { src, gifData, ...rest } = source;
    void gifData;
    tunnelAssets.push({
      ...rest,
      assetId: await assetIdFor(src, source.name)
    });
  }

  const gifVoronoiAssets: SerializedGifVoronoiAsset[] = [];
  for (const source of doc.gifVoronoiAssets) {
    const { src, gifData, ...rest } = source;
    void gifData;
    gifVoronoiAssets.push({
      ...rest,
      assetId: await assetIdFor(src, source.name)
    });
  }

  const serializeLandscapeAsset = async (source: LandscapeAsset): Promise<SerializedLandscapeAsset> => {
    const { src, gifData, ...rest } = source;
    void gifData;
    return { ...rest, assetId: await assetIdFor(src, source.name) };
  };
  const landscapeTerrainAssets = await Promise.all(doc.landscapeTerrainAssets.map(serializeLandscapeAsset));
  const landscapeSkySources: SerializedLandscapeSkySource[] = await Promise.all(doc.landscapeSkySources.map(async source => ({
    ...source,
    assets: await Promise.all(source.assets.map(serializeLandscapeAsset))
  })));

  const ringsAssets = await Promise.all(doc.ringsAssets.map(async source => {
    const { src, gifData, ...rest } = source;
    void gifData;
    return { ...rest, assetId: await assetIdFor(src, source.name) };
  }));

  const underpainting = useStore.getState().polygonUnderpainting;
  let polygonUnderpainting: SerializedPolygonUnderpainting | undefined;
  if (underpainting) {
    const { src, ...rest } = underpainting;
    polygonUnderpainting = { ...rest, assetId: await assetIdFor(src, underpainting.name) };
  }

  // Folder assets dedupe by object URL, so shapes textured from the folder
  // share its embedded copy instead of storing each GIF twice.
  const textureFolder = useStore.getState().polygonTextureFolder;
  let polygonTextureFolder: SerializedPolygonTextureFolder | undefined;
  if (textureFolder) {
    const assets = [];
    for (const { id, name, src } of textureFolder.assets) {
      assets.push({ id, name, assetId: await assetIdFor(src, name) });
    }
    polygonTextureFolder = { name: textureFolder.name, assets };
  }

  const gridAssets = await Promise.all(doc.gridAssets.map(async source => ({
    id: source.id, name: source.name, assetId: await assetIdFor(source.src, source.name)
  })));
  const glitchAssets = await Promise.all(doc.glitchAssets.map(async source => ({
    id: source.id, name: source.name, assetId: await assetIdFor(source.src, source.name)
  })));
  const paint: SerializedPaint = {
    version: doc.paint?.autopaint ? 2 : 1,
    autopaint: doc.paint?.autopaint,
    assets: await Promise.all((doc.paint?.assets ?? []).map(async source => ({
      id: source.id, name: source.name, retired: source.retired, assetId: await assetIdFor(source.src, source.name)
    }))),
    strokes: doc.paint?.strokes ?? []
  };
  const kaleidoAssets = await Promise.all(doc.kaleidoAssets.map(async source => ({
    id: source.id, name: source.name, assetId: await assetIdFor(source.src, source.name)
  })));
  const payload: ProjectFileV21 = {
    app: 'slapchop',
    version: 21,
    paint,
    gridAssets,
    grid: doc.grid,
    glitchAssets,
    glitch: doc.glitch,
    kaleidoAssets,
    kaleido: doc.kaleido,
    savedAt: new Date().toISOString(),
    canvasBg: doc.canvasBg,
    canvasAspect: doc.canvasAspect,
    appMode: useStore.getState().appMode,
    masterFx: doc.masterFx,
    layers,
    polygonLayers,
    mesh3dLayers,
    camera3d: doc.camera3d,
    flythroughAssets,
    flythrough: doc.flythrough,
    ringsAssets,
    rings: doc.rings,
    tunnelAssets,
    tunnel: doc.tunnel,
    gifVoronoiAssets,
    gifVoronoi: doc.gifVoronoi,
    landscapeTerrainAssets,
    landscapeSkySources,
    landscape: doc.landscape,
    polygonUnderpainting,
    polygonTextureFolder,
    assets
  };

  return new Blob([JSON.stringify(payload)], { type: 'application/json' });
}

export async function saveProject(): Promise<void> {
  const blob = await createProjectBlob();
  await saveBlob(blob, `slapchop-${timestamp()}.slapchop`);
}

export async function openProject(file: File): Promise<void> {
  const payload = JSON.parse(await file.text()) as ProjectFile;
  if (payload.app !== 'slapchop' || ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21].includes(payload.version)) {
    throw new Error('Not a recognized slapchop project file.');
  }

  // Materialize each asset once: data URL -> object URL (+ re-parsed GIF data)
  const materialized = new Map<string, MaterializedAsset>();
  for (const [id, asset] of Object.entries(payload.assets)) {
    const blob = await (await fetch(asset.dataUrl)).blob();
    const assetFile = new File([blob], asset.name, { type: asset.type });
    const src = URL.createObjectURL(assetFile);
    const gifData = await parseGifFile(assetFile);
    materialized.set(id, { src, gifData: gifData || undefined });
  }

  let doc: DocumentState;
  try {
    doc = restoreProjectDocument(payload, materialized);
    doc.kaleidoAssets = await decodeKaleidoStills(doc.kaleidoAssets);
  } catch (error) {
    for (const asset of materialized.values()) {
      URL.revokeObjectURL(asset.src);
      for (const frame of asset.gifData?.frames ?? []) if ('close' in frame.image) frame.image.close();
    }
    throw error;
  }
  const underpainting = restorePolygonUnderpainting(payload, materialized);
  const textureFolder = restorePolygonTextureFolder(payload, materialized);
  useStore.getState().loadDocument(doc);
  useStore.getState().setPolygonUnderpainting(underpainting);
  useStore.getState().setPolygonTextureFolder(textureFolder);
  const appMode = restoreProjectAppMode(payload);
  if (appMode) useStore.getState().setAppMode(appMode);
  clearHistory();
}

// Pure compatibility boundary: asset I/O happens before this function, while
// persisted mode fields are copied without reinterpretation. Keeping it pure
// makes legacy-format behavior testable as mode UIs begin to diverge.
export function restoreProjectDocument(
  payload: ProjectFile,
  materialized: ReadonlyMap<string, MaterializedAsset> = new Map()
): DocumentState {
  const layers: Layer[] = payload.layers.map((sl) => {
    const { assetId, ...rest } = sl;
    const asset = materialized.get(assetId);
    return { ...rest, src: asset?.src ?? '', gifData: asset?.gifData };
  });

  const polygonLayers: PolygonLayer[] = payload.polygonLayers.map((sp) => {
    const { assetId, ...rest } = sp;
    const asset = assetId ? materialized.get(assetId) : undefined;
    const polygon: PolygonLayer = { ...rest, src: asset?.src, gifData: asset?.gifData };
    if (polygon.brush) polygon.brush = normalizePolygonBrush(polygon.brush, polygon.points.length, DEFAULT_BRUSH_TOOL);
    return polygon;
  });

  // V1 files predate 3D Mesh Mode entirely: no mesh3dLayers key, default camera.
  const mesh3dLayers: Mesh3dLayer[] = payload.version !== 1
    ? payload.mesh3dLayers.map((sm) => {
      const { assetId, ...rest } = sm;
      const asset = assetId ? materialized.get(assetId) : undefined;
      return { ...rest, src: asset?.src, gifData: asset?.gifData };
    })
    : [];

  const camera3d: Camera3dConfig = payload.version !== 1 && payload.camera3d
    ? { ...DEFAULT_CAMERA3D, ...payload.camera3d }
    : { ...DEFAULT_CAMERA3D };

  const masterFx: MasterFxConfig = payload.masterFx
    ? { ...DEFAULT_MASTER_FX, ...payload.masterFx }
    : { ...DEFAULT_MASTER_FX };

  const hasFlythrough = 'flythroughAssets' in payload;
  const flythroughAssets: FlythroughAsset[] = hasFlythrough
    ? payload.flythroughAssets.map((source) => {
      const { assetId, ...rest } = source;
      const asset = materialized.get(assetId);
      return { ...rest, src: asset?.src ?? '', gifData: asset?.gifData };
    })
    : [];

  const flythrough: FlythroughConfig = hasFlythrough && payload.flythrough
    ? { ...DEFAULT_FLYTHROUGH, ...payload.flythrough }
    : { ...DEFAULT_FLYTHROUGH };

  const hasTunnel = 'tunnelAssets' in payload;
  const tunnelAssets: TunnelAsset[] = hasTunnel
    ? payload.tunnelAssets.map((source) => {
      const { assetId, ...rest } = source;
      const asset = materialized.get(assetId);
      return { ...rest, src: asset?.src ?? '', gifData: asset?.gifData };
    })
    : [];

  const tunnel: TunnelConfig = hasTunnel && payload.tunnel
    ? {
      ...DEFAULT_TUNNEL,
      ...payload.tunnel,
      palette: [...(payload.tunnel.palette ?? DEFAULT_TUNNEL.palette)],
      textureScaleMotion: payload.tunnel.textureScaleMotion
        ? { ...DEFAULT_TUNNEL_SCALE_MOTION, ...payload.tunnel.textureScaleMotion }
        : undefined
    }
    : { ...DEFAULT_TUNNEL, palette: [...DEFAULT_TUNNEL.palette] };

  const hasGifVoronoi = 'gifVoronoiAssets' in payload;
  const gifVoronoiAssets: GifVoronoiAsset[] = hasGifVoronoi
    ? payload.gifVoronoiAssets.map((source) => {
      const { assetId, ...rest } = source;
      const asset = materialized.get(assetId);
      if (!asset?.gifData) {
        throw new Error(`GIF Voronoi source “${source.name}” could not be decoded.`);
      }
      return { ...rest, src: asset.src, gifData: asset.gifData };
    })
    : [];

  const gifVoronoi: GifVoronoiConfig = hasGifVoronoi && payload.gifVoronoi
    ? { ...DEFAULT_GIF_VORONOI, ...payload.gifVoronoi, palette: [...(payload.gifVoronoi.palette ?? DEFAULT_GIF_VORONOI.palette)] }
    : { ...DEFAULT_GIF_VORONOI, palette: [...DEFAULT_GIF_VORONOI.palette] };

  const materializeLandscapeAsset = (source: SerializedLandscapeAsset): LandscapeAsset => {
    const { assetId, ...rest } = source;
    const asset = materialized.get(assetId);
    if (!asset?.gifData) throw new Error(`Landscape source “${source.name}” could not be decoded.`);
    return { ...rest, src: asset.src, gifData: asset.gifData };
  };
  const landscapeTerrainAssets: LandscapeAsset[] = 'landscapeTerrainAssets' in payload
    ? payload.landscapeTerrainAssets.map(materializeLandscapeAsset)
    : [];
  const landscapeSkySources: LandscapeSkySource[] = 'landscapeTerrainAssets' in payload
    ? payload.landscapeSkySources.map(source => ({
      ...source,
      assets: source.assets.map(materializeLandscapeAsset)
    }))
    : [];
  const landscape: LandscapeConfig = 'landscapeTerrainAssets' in payload && payload.landscape
    ? { ...DEFAULT_LANDSCAPE, ...payload.landscape }
    : { ...DEFAULT_LANDSCAPE };

  const ringsAssets: RingsAsset[] = payload.version >= 7 && 'ringsAssets' in payload ? payload.ringsAssets.map(source => {
    const { assetId, ...rest } = source;
    const asset = materialized.get(assetId);
    if (!asset) throw new Error(`GIF Rings source “${source.name}” is missing.`);
    return { ...rest, src: asset.src, gifData: asset.gifData };
  }) : [];

  if (payload.version >= 9 && 'gridAssets' in payload && !Array.isArray(payload.gridAssets)) {
    throw new Error('GIF Grid library must be an array of sources.');
  }
  const gridIds = new Set<string>();
  const gridAssets: GridAsset[] = payload.version >= 9 && 'gridAssets' in payload ? payload.gridAssets.map(source => {
    if (!source || typeof source.id !== 'string' || !source.id || typeof source.name !== 'string'
      || typeof source.assetId !== 'string' || gridIds.has(source.id)) {
      throw new Error('GIF Grid contains an invalid or duplicate source.');
    }
    gridIds.add(source.id);
    const asset = materialized.get(source.assetId);
    if (!asset?.gifData) throw new Error(`GIF Grid source “${source.name}” could not be decoded.`);
    return { id: source.id, name: source.name, src: asset.src, gifData: asset.gifData };
  }) : [];

  if (payload.version >= 16 && 'glitchAssets' in payload && !Array.isArray(payload.glitchAssets)) {
    throw new Error('GIF Glitch library must be an array of sources.');
  }
  const glitchIds = new Set<string>();
  const glitchAssets: GlitchAsset[] = payload.version >= 16 && 'glitchAssets' in payload ? payload.glitchAssets.map(source => {
    if (!source || typeof source.id !== 'string' || !source.id || typeof source.name !== 'string'
      || typeof source.assetId !== 'string' || glitchIds.has(source.id)) {
      throw new Error('GIF Glitch contains an invalid or duplicate source.');
    }
    glitchIds.add(source.id);
    const asset = materialized.get(source.assetId);
    if (!asset?.gifData) throw new Error(`GIF Glitch source “${source.name}” could not be decoded.`);
    return { id: source.id, name: source.name, src: asset.src, gifData: asset.gifData };
  }) : [];

  // Unlike Glitch, the kaleidoscope also accepts static images, so only the
  // asset itself must resolve (same contract as Rings' library).
  if (payload.version >= 19 && 'kaleidoAssets' in payload && !Array.isArray(payload.kaleidoAssets)) {
    throw new Error('GIF Kaleidoscope library must be an array of sources.');
  }
  const kaleidoIds = new Set<string>();
  const kaleidoAssets: KaleidoAsset[] = payload.version >= 19 && 'kaleidoAssets' in payload ? payload.kaleidoAssets.map(source => {
    if (!source || typeof source.id !== 'string' || !source.id || typeof source.name !== 'string'
      || typeof source.assetId !== 'string' || kaleidoIds.has(source.id)) {
      throw new Error('GIF Kaleidoscope contains an invalid or duplicate source.');
    }
    kaleidoIds.add(source.id);
    const asset = materialized.get(source.assetId);
    if (!asset) throw new Error(`GIF Kaleidoscope source “${source.name}” is missing.`);
    return { id: source.id, name: source.name, src: asset.src, gifData: asset.gifData };
  }) : [];

  if (payload.version >= 12 && (!('paint' in payload) || !payload.paint)) {
    throw new Error(`GIF Paint document is missing from this V${payload.version} project.`);
  }

  return {
    paint: restorePaint(payload.version >= 12 && 'paint' in payload ? payload.paint : undefined, materialized),
    gridAssets,
    grid: normalizeGrid(payload.version >= 9 && 'grid' in payload ? payload.grid : undefined),
    glitchAssets,
    glitch: normalizeGlitch(payload.version >= 16 && 'glitch' in payload ? payload.glitch : undefined),
    kaleidoAssets,
    kaleido: normalizeKaleido(payload.version >= 19 && 'kaleido' in payload
      ? payload.version === 21 ? payload.kaleido : {
        ...(payload.version === 19 ? withoutKaleidoMotion(payload.kaleido) : payload.kaleido),
        ...KALEIDO_COLLAGE_DEFAULTS
      }
      : undefined),
    ringsAssets,
    rings: normalizeRings(payload.version >= 7 && 'rings' in payload ? payload.rings : undefined),
    layers,
    polygonLayers,
    mesh3dLayers,
    camera3d,
    flythroughAssets,
    flythrough,
    tunnelAssets,
    tunnel,
    gifVoronoiAssets,
    gifVoronoi,
    landscapeTerrainAssets,
    landscapeSkySources,
    landscape,
    canvasBg: payload.canvasBg,
    canvasAspect: restoreCanvasAspect(payload),
    masterFx
  };
}

function restoreCanvasAspect(payload: ProjectFile): CanvasAspect {
  // Every file before V15 was authored in the portrait frame.
  if (payload.version < 15 || !('canvasAspect' in payload)) return DEFAULT_CANVAS_ASPECT;
  if (!isCanvasAspect(payload.canvasAspect)) {
    throw new Error(`Unsupported canvas aspect “${String(payload.canvasAspect)}” in this V${payload.version} project.`);
  }
  return payload.canvasAspect;
}

export function restorePolygonUnderpainting(
  payload: ProjectFile,
  materialized: ReadonlyMap<string, MaterializedAsset> = new Map()
): PolygonUnderpainting | null {
  if (payload.version < 7 || !('polygonUnderpainting' in payload) || !payload.polygonUnderpainting) return null;
  const { assetId, ...rest } = payload.polygonUnderpainting;
  const asset = materialized.get(assetId);
  if (!asset) throw new Error(`Tiled GIF underpainting “${rest.name}” is missing from the project file.`);
  return {
    ...rest,
    src: asset.src,
    visible: rest.visible !== false,
    opacity: Number.isFinite(rest.opacity) ? Math.min(1, Math.max(0, rest.opacity)) : 0.5
  };
}

export function restorePolygonTextureFolder(
  payload: ProjectFile,
  materialized: ReadonlyMap<string, MaterializedAsset> = new Map()
): PolygonTextureFolder | null {
  if (payload.version < 8 || !('polygonTextureFolder' in payload) || !payload.polygonTextureFolder) return null;
  const { name, assets } = payload.polygonTextureFolder;
  const restored = assets.map(({ id, name: assetName, assetId }) => {
    const asset = materialized.get(assetId);
    if (!asset) throw new Error(`Tiled GIF folder texture “${assetName}” is missing from the project file.`);
    return { id, name: assetName, src: asset.src, gifData: asset.gifData };
  });
  return restored.length > 0 ? { name, assets: restored } : null;
}
