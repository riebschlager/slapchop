import { GpuPaintRenderer } from '../modes/paint/gpuPaint';
import { PaintPreviewRenderer } from '../modes/paint/preview';
import { PaintRenderer } from '../modes/paint/renderer';
import { resolveGrid } from '../modes/grid/model';
import { CpuGlitchRenderer } from '../modes/glitch/cpuRenderer';
import { GpuGlitchRenderer } from '../modes/glitch/gpu/GpuGlitchRenderer';
import { GlitchMotionTextures } from '../modes/glitch/gpu/MotionTextures';
import { isGpuGlitchEnabled } from '../modes/glitch/look';
import { KaleidoGpuRenderer } from '../modes/kaleido/gpu/KaleidoGpuRenderer';
import { resolveRings } from '../modes/rings/model';
import { mirroredTextureSource } from '../lib/textureMapping';
import { TextureTiling } from '../types';
import {
  autoDetectRenderer,
  BlurFilter,
  CanvasSource,
  ColorMatrixFilter,
  Container,
  Filter,
  Graphics,
  ImageSource,
  NoiseFilter,
  MeshSimple,
  RenderTexture,
  Renderer,
  Sprite,
  Texture,
  TilingSprite,
  type BLEND_MODES
} from 'pixi.js';
import 'pixi.js/advanced-blend-modes';
import './hueBlend';
import { RgbSplitFilter } from './filters/rgbSplitFilter';
import { DuotoneFilter } from './filters/duotoneFilter';
import { ScanlinesFilter } from './filters/scanlinesFilter';
import { SmudgeFilter } from './filters/smudgeFilter';
import { isSmudgeActive, resolveSmudgeParams } from '../lib/smudge';
import { GifData, Layer, PolygonLayer, PolygonPoint } from '../types';
import { getGifFrameIndexAtTime } from '../lib/gifUtils';
import { getExportProfiler } from '../lib/exportProfiler';
import {
  applyMotion,
  getDeformedPoints,
  getInstances,
  getModulatedLayer,
  getPolygonSymmetryTransforms,
  resolveSymmetryParams
} from '../lib/motion';
import { getVoronoiCells, VoronoiCell } from '../lib/voronoi';
import { getBrushDrawOnProgress, getBrushPieces, getPiecesBounds, isBrushAnimated, isPolygonShapeRenderable } from '../lib/brushStroke';
import { RenderState, getCachedImage, getDesignSize, getLayerSize } from './render2d';
import { CanvasSize, getCanvasSize, getPatternAnchor } from '../lib/canvasSize';
import type { ThreeSceneRenderer } from './threeRenderer';
import type { FlythroughRenderer } from './flythroughRenderer';
import type { TunnelRenderer } from './tunnelRenderer';
import type { LandscapeRenderer } from './landscapeRenderer';
import {
  buildGifVoronoiLayout,
  gifVoronoiCoverRect,
  gifVoronoiGeometryFrameKey,
  gifVoronoiSourceTime,
  GifVoronoiCell
} from '../lib/gifVoronoi';
import { isNative } from '../lib/native';

// The app's BlendMode strings are identical to Pixi's names. The advanced set
// ('color-dodge', 'color-burn', 'saturation', 'color', 'luminosity') comes from
// the advanced-blend-modes import; 'hue' is registered by ./hueBlend.
function toBlendMode(mode: string): BLEND_MODES {
  return mode as BLEND_MODES;
}

// Dev flag: ?renderer=webgl forces the native backend in a browser session.
function isWebglForced(): boolean {
  return typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('renderer') === 'webgl';
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

const DEG = Math.PI / 180;

// Draws a polygon's shape rings (its outline, or a brush stroke's convex
// pieces) as separately triangulated fills, so overlapping pieces union in
// both masks and colour fills without ever triangulating a self-intersecting
// outline.
function fillRings(g: Graphics, rings: PolygonPoint[][], color: number | string): void {
  g.clear();
  for (const ring of rings) g.poly(ring, true).fill(color);
}

// A masked copy of the layer's own sprite, used only in voronoi mode. Mask
// and sprite live in the same wrapper so displacing the wrapper moves both
// together (a rigid "shard"), matching the Canvas 2D voronoi path.
interface VoronoiShardNode {
  wrapper: Container;
  sprite: Sprite;
  maskG: Graphics;
}

interface SymmetryNode {
  container: Container;
  sprites: Sprite[];
  shards: VoronoiShardNode[];
  voronoiKey: string;
  voronoiCells: VoronoiCell[];
}

// One instance per symmetrized copy. Pixi display objects can only have a
// single parent, so each copy needs its own mask/tiler/fill/stroke set,
// pooled the same way SymmetryNode pools sprites.
interface PolygonInstanceNode {
  wrapper: Container;
  // Brush shapes only: the border drawn as an outset stroke behind the fill.
  borderG: Graphics;
  tiler: TilingSprite;
  maskG: Graphics;
  fillG: Graphics;
  strokeG: Graphics;
}

// One shard per Voronoi cell. Two nested container masks (outer = parent
// shape, inner = this cell) intersect automatically through Pixi's render
// pipeline — no polygon-polygon boolean math needed, same idea as chaining
// two ctx.clip() calls in the Canvas 2D path.
interface PolygonVoronoiShardNode {
  outer: Container;
  parentMaskG: Graphics;
  inner: Container;
  cellMaskG: Graphics;
  tiler: TilingSprite;
  fillG: Graphics;
  strokeG: Graphics;
}

interface PolygonNode {
  container: Container;
  instances: PolygonInstanceNode[];
  voronoiShards: PolygonVoronoiShardNode[];
  voronoiKey: string;
  voronoiCells: VoronoiCell[];
  // Change-detection keys so Graphics geometry is only rebuilt when needed.
  pointsRef: PolygonLayer['points'] | null;
  brushRef: PolygonLayer['brush'] | null;
  fillColor: string | undefined;
  strokeColor: string | undefined;
  strokeWidth: number;
}

interface GifVoronoiCellNode {
  wrapper: Container;
  content: Container;
  sprite: TilingSprite;
  fill: Sprite;
  maskG: Graphics;
}

/**
 * GPU renderer: mirrors the document into a Pixi scene graph each frame and
 * renders it with WebGPU (WebGL fallback). Pure function of (t, state) like
 * the Canvas 2D path — exports extract any (t, resolution) deterministically.
 */
export class PixiSceneRenderer {
  private renderer: Renderer;
  private stage = new Container();
  // Design frame of the state most recently synced; every sync refreshes it.
  private design: CanvasSize = getCanvasSize(undefined);
  private bg = new Graphics();
  private root = new Container();
  private symContainer = new Container();
  private polyContainer = new Container();
  private mirroredTextures = new Map<Texture, Map<TextureTiling, Texture>>();
  private gifVoronoiContainer = new Container();
  private mesh3dSprite = new Sprite();
  private flythroughSprite = new Sprite();
  private lastPaintSession: PaintRenderer | PaintPreviewRenderer | null = null;
  private paintPreviewRenderer: PaintPreviewRenderer | null = null;
  private paintRenderer: PaintRenderer | null = null;
  private paintSprite = new Sprite();
  private gpuPaintPreview: GpuPaintRenderer | null = null;
  private gpuPaintExport: GpuPaintRenderer | null = null;
  private gpuPaintEnabled = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('paint') === 'gpu';
  private paintTexture: Texture | null = null;
  private lastGlitchSession: CpuGlitchRenderer | null = null;
  private glitchPreviewRenderer: CpuGlitchRenderer | null = null;
  private glitchRenderer: CpuGlitchRenderer | null = null;
  private glitchSprite = new Sprite();
  private glitchTexture: Texture | null = null;
  // GIF Glitch renders GPU-first unless ?glitch=lite asks for the Canvas 2D
  // look (docs/architecture/glitch-gpu-first.md); see isGpuGlitchEnabled.
  private gpuGlitchEnabled = isGpuGlitchEnabled();
  private gpuGlitchPreview: GpuGlitchRenderer | null = null;
  private gpuGlitchExport: GpuGlitchRenderer | null = null;
  // Packed motion vectors per (GIF, frame), shared by both GPU glitch renderers.
  private glitchMotionTextures: GlitchMotionTextures | null = null;
  private kaleidoPreview: KaleidoGpuRenderer | null = null;
  private kaleidoExport: KaleidoGpuRenderer | null = null;
  private gridContainer = new Container();
  private gridSprites: Sprite[] = [];
  private gridMeshes: MeshSimple[] = [];
  private ringsContainer = new Container();
  private ringsSprites: Sprite[] = [];
  private tunnelSprite = new Sprite();
  private landscapeSprite = new Sprite();

  // Lazily created (and lazily *imported* — three.js is a ~600KB dependency
  // that only users who touch 3D mode should ever download) on first use.
  // The 3D scene renders to its own offscreen canvas (see threeRenderer.ts);
  // mesh3dTexture wraps that canvas as a Pixi texture so the 3D output
  // composites through the same Master FX stack.
  private three: ThreeSceneRenderer | null = null;
  private threeLoading: Promise<void> | null = null;
  private destroyed = false;
  private mesh3dTexture: Texture<CanvasSource> | null = null;
  private mesh3dTexW = 0;
  private mesh3dTexH = 0;
  private flythroughRenderer: FlythroughRenderer | null = null;
  private flythroughLoading: Promise<void> | null = null;
  private flythroughTexture: Texture<CanvasSource> | null = null;
  private flythroughTexW = 0;
  private flythroughTexH = 0;
  private tunnelRenderer: TunnelRenderer | null = null;
  private tunnelLoading: Promise<void> | null = null;
  private tunnelTexture: Texture<CanvasSource> | null = null;
  private tunnelTexW = 0;
  private tunnelTexH = 0;
  private landscapeRenderer: LandscapeRenderer | null = null;
  private landscapeLoading: Promise<void> | null = null;
  private landscapeTexture: Texture<CanvasSource> | null = null;
  private landscapeTexW = 0;
  private landscapeTexH = 0;

  private symNodes = new Map<string, SymmetryNode>();
  private polyNodes = new Map<string, PolygonNode>();
  private symOrder = '';
  private polyOrder = '';
  private gifVoronoiNodes: GifVoronoiCellNode[] = [];
  private gifVoronoiLayout: GifVoronoiCell[] = [];
  private gifVoronoiLayoutKey = '';
  private gifVoronoiGeometryKey = '';
  private gifVoronoiGutterG = new Graphics();
  private gifVoronoiGutterKey = '';

  private gifTextures = new Map<GifData, Texture[]>();
  private staticTextures = new Map<string, Texture>();

  private rgbSplitFilter = new RgbSplitFilter();
  private duotoneFilter = new DuotoneFilter();
  private scanlinesFilter = new ScanlinesFilter();
  private smudgeFilter = new SmudgeFilter();
  private noiseFilter = new NoiseFilter();
  private blurFilter = new BlurFilter();
  private colorMatrixFilter = new ColorMatrixFilter();

  private bgW = 0;
  private bgH = 0;
  private bgColor = '';
  private exportTarget: RenderTexture | null = null;
  private exportTargetW = 0;
  private exportTargetH = 0;

  private constructor(renderer: Renderer) {
    this.renderer = renderer;
    this.stage.addChild(this.bg, this.root, this.mesh3dSprite, this.flythroughSprite, this.tunnelSprite, this.landscapeSprite);
    this.root.addChild(this.paintSprite, this.glitchSprite, this.gridContainer, this.ringsContainer, this.symContainer, this.polyContainer, this.gifVoronoiContainer);
    this.gifVoronoiContainer.addChild(this.gifVoronoiGutterG);
    this.mesh3dSprite.visible = false;
    this.flythroughSprite.visible = false;
    this.tunnelSprite.visible = false;
    this.landscapeSprite.visible = false;
  }

  static async create(canvas: HTMLCanvasElement): Promise<PixiSceneRenderer> {
    const renderer = await autoDetectRenderer({
      // The Tauri shell runs on WKWebView, where WebGL is the only reliable
      // backend. `?renderer=webgl` reproduces that native path in a browser so
      // GPU parity can be checked without a native build.
      preference: isNative() || isWebglForced() ? 'webgl' : 'webgpu',
      canvas,
      width: getCanvasSize(undefined).width,
      height: getCanvasSize(undefined).height,
      antialias: true,
      backgroundAlpha: 0,
      gcActive: false
    });
    return new PixiSceneRenderer(renderer);
  }

  get rendererType(): string {
    return this.renderer.name; // 'webgpu' | 'webgl'
  }

  /** Render the scene at time t to the live canvas. */
  render(t: number, state: RenderState) {
    // The live canvas renders at design resolution; an aspect switch resizes
    // its backing store before the frame is drawn.
    const design = getDesignSize(state);
    if (this.renderer.width !== design.width || this.renderer.height !== design.height) {
      this.renderer.resize(design.width, design.height);
    }
    this.sync(t, state, design.width, design.height, true);
    this.renderer.render(this.stage);
  }

  /**
   * Render the scene at time t into a reusable offscreen RenderTexture and
   * copy its pixels into the caller-owned canvas. Long exports must not create
   * a new GPU render target and DOM canvas for every frame.
   */
  extract(t: number, state: RenderState, width: number, height: number, target: HTMLCanvasElement): void {
    const extracted = this.renderToPixels(t, state, width, height);
    if (target.width !== width) target.width = width;
    if (target.height !== height) target.height = height;
    const ctx = target.getContext('2d');
    if (!ctx) throw new Error('Could not create the export canvas context.');
    getExportProfiler().time('canvas.copy', () =>
      ctx.putImageData(new ImageData(extracted.pixels, extracted.width, extracted.height), 0, 0));
  }

  /**
   * Render the scene at time t and hand back the RGBA bytes, skipping the
   * Canvas 2D round-trip that `extract` performs. Callers that pipe frames
   * straight to an encoder use this; the returned buffer is the same one
   * `extract` would have copied, so orientation, channel order, and alpha
   * behavior are identical between the two.
   *
   * The buffer belongs to the caller for the duration of the call only — Pixi
   * allocates a fresh one per readback.
   */
  extractPixels(t: number, state: RenderState, width: number, height: number): Uint8Array {
    const { pixels } = this.renderToPixels(t, state, width, height);
    return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  }

  /**
   * Shared by both extraction paths. Long exports must not create a new GPU
   * render target for every frame, hence the reused RenderTexture.
   */
  private renderToPixels(t: number, state: RenderState, width: number, height: number) {
    // Stage timings are no-ops unless an export profile is running. On WebGL,
    // `render` only queues work, so the draw cost lands in the readback below.
    const profiler = getExportProfiler();
    profiler.time('scene.sync', () => this.sync(t, state, width, height));
    if (!this.exportTarget || this.exportTargetW !== width || this.exportTargetH !== height) {
      this.exportTarget?.destroy(true);
      this.exportTarget = RenderTexture.create({ width, height });
      this.exportTargetW = width;
      this.exportTargetH = height;
    }
    const exportTarget = this.exportTarget;
    profiler.time('gpu.draw', () =>
      this.renderer.render({ container: this.stage, target: exportTarget }));
    return profiler.time('gpu.readback', () => this.renderer.extract.pixels(exportTarget));
  }

  destroy() {
    this.destroyed = true;
    this.releasePaint();
    this.releaseGlitch();
    this.releaseKaleido();
    this.clearGridMeshes();
    for (const modes of this.mirroredTextures.values()) for (const texture of modes.values()) texture.destroy(true);
    this.mirroredTextures.clear();
    for (const arr of this.gifTextures.values()) arr.forEach((tx) => tx.destroy(true));
    this.gifTextures.clear();
    for (const tx of this.staticTextures.values()) tx.destroy(true);
    this.staticTextures.clear();
    this.three?.destroy();
    this.flythroughRenderer?.destroy();
    this.tunnelRenderer?.destroy();
    this.landscapeRenderer?.destroy();
    this.mesh3dTexture?.destroy(true);
    this.flythroughTexture?.destroy(true);
    this.tunnelTexture?.destroy(true);
    this.landscapeTexture?.destroy(true);
    this.exportTarget?.destroy(true);
    this.exportTarget = null;
    // Masks are children of the nodes they clip, so the stage teardown below
    // frees them along with everything else in the tree.
    this.gifVoronoiNodes = [];
    this.symNodes.clear();
    this.polyNodes.clear();
    this.rgbSplitFilter.destroy();
    this.duotoneFilter.destroy();
    this.scanlinesFilter.destroy();
    this.smudgeFilter.destroy();
    this.noiseFilter.destroy();
    this.blurFilter.destroy();
    this.colorMatrixFilter.destroy();
    this.stage.destroy({ children: true });
    this.renderer.destroy();
  }

  // ---------------------------------------------------------------- scene sync

  private sync(t: number, state: RenderState, width: number, height: number, preview = false) {
    this.design = getDesignSize(state);
    this.layout(
      width,
      height,
      state.appMode === 'gif-grid' ? state.grid.backgroundColor : state.appMode === 'gif-glitch' ? state.glitch.backgroundColor : state.appMode === 'gif-kaleido' ? state.kaleido.backgroundColor : state.appMode === 'rings' ? state.rings.backgroundColor : state.appMode === 'tunnel'
        ? state.tunnel.voidColor
        : state.appMode === 'gif-voronoi'
          ? state.gifVoronoi.backgroundColor
          : state.appMode === 'landscape'
            ? state.landscape.skyBackgroundColor
          : state.canvasBg
    );

    const symVisible = state.appMode === 'symmetry';
    const mesh3dVisible = state.appMode === '3d';
    const flythroughVisible = state.appMode === 'flythrough';
    const tunnelVisible = state.appMode === 'tunnel';
    const gifVoronoiVisible = state.appMode === 'gif-voronoi';
    const landscapeVisible = state.appMode === 'landscape';
    this.paintSprite.visible = state.appMode === 'gif-paint' && !this.gpuPaintEnabled;
    if (this.gpuPaintPreview) this.gpuPaintPreview.container.visible = state.appMode === 'gif-paint' && preview;
    if (this.gpuPaintExport) this.gpuPaintExport.container.visible = state.appMode === 'gif-paint' && !preview;
    if (state.appMode !== 'gif-paint') this.releasePaint();
    this.glitchSprite.visible = state.appMode === 'gif-glitch' && !this.gpuGlitchEnabled;
    if (this.gpuGlitchPreview) this.gpuGlitchPreview.container.visible = state.appMode === 'gif-glitch' && preview;
    if (this.gpuGlitchExport) this.gpuGlitchExport.container.visible = state.appMode === 'gif-glitch' && !preview;
    if (state.appMode !== 'gif-glitch') this.releaseGlitch();
    if (this.kaleidoPreview) this.kaleidoPreview.container.visible = state.appMode === 'gif-kaleido' && preview;
    if (this.kaleidoExport) this.kaleidoExport.container.visible = state.appMode === 'gif-kaleido' && !preview;
    if (state.appMode !== 'gif-kaleido') this.releaseKaleido();
    this.gridContainer.visible = state.appMode === 'gif-grid';
    if (state.appMode !== 'gif-grid') {
      this.clearGridMeshes();
      this.gridSprites.forEach(sprite => sprite.destroy());
      this.gridSprites = [];
    }
    this.ringsContainer.visible = state.appMode === 'rings';
    if (state.appMode !== 'rings') {
      this.ringsSprites.forEach(sprite => sprite.destroy());
      this.ringsSprites = [];
    }
    this.symContainer.visible = symVisible;
    this.polyContainer.visible = state.appMode === 'polygon';
    this.gifVoronoiContainer.visible = gifVoronoiVisible;
    this.mesh3dSprite.visible = mesh3dVisible;
    this.flythroughSprite.visible = flythroughVisible;
    this.tunnelSprite.visible = tunnelVisible;
    this.landscapeSprite.visible = landscapeVisible;
    if (!tunnelVisible && this.tunnelRenderer) {
      this.tunnelRenderer.destroy();
      this.tunnelRenderer = null;
      this.tunnelTexture?.destroy(true);
      this.tunnelTexture = null;
      this.tunnelSprite.texture = Texture.EMPTY;
      this.tunnelTexW = 0;
      this.tunnelTexH = 0;
    }
    if (!landscapeVisible && this.landscapeRenderer) {
      this.landscapeRenderer.destroy();
      this.landscapeRenderer = null;
      this.landscapeTexture?.destroy(true);
      this.landscapeTexture = null;
      this.landscapeSprite.texture = Texture.EMPTY;
      this.landscapeTexW = 0;
      this.landscapeTexH = 0;
    }

    // Node membership tracks the document in every mode so deletions (and
    // undo of deletions) are handled even while another mode is active.
    this.reconcileSymNodes(state.layers);
    this.reconcilePolyNodes(state.polygonLayers);

    if (state.appMode === 'gif-paint' && state.paint && this.gpuPaintEnabled) {
      if (preview && !this.gpuPaintPreview) {
        this.gpuPaintPreview = new GpuPaintRenderer(this.renderer, true);
        this.root.addChild(this.gpuPaintPreview.container);
      }
      if (!preview && !this.gpuPaintExport) {
        this.gpuPaintExport = new GpuPaintRenderer(this.renderer, false);
        this.root.addChild(this.gpuPaintExport.container);
      }
      const painter = preview ? this.gpuPaintPreview! : this.gpuPaintExport!;
      painter.render(state.paint, t - (state.paintEpoch ?? 0), width, height, state.paintDraft);
    } else if (state.appMode === 'gif-paint' && state.paint) {
      if (preview && !this.paintPreviewRenderer) this.paintPreviewRenderer = new PaintPreviewRenderer();
      if (!preview && !this.paintRenderer) this.paintRenderer = new PaintRenderer();
      const painter = preview ? this.paintPreviewRenderer! : this.paintRenderer!;
      const previousRevision = painter.revision;
      const canvas = painter.render(state.paint, t - (state.paintEpoch ?? 0), width, height, state.paintDraft);
      if (this.paintTexture && (this.paintTexture.source.width !== width || this.paintTexture.source.height !== height || this.lastPaintSession !== painter)) {
        this.paintSprite.texture = Texture.EMPTY;
        this.paintTexture.destroy(true);
        this.paintTexture = null;
      }
      if (!this.paintTexture) {
        this.paintTexture = new Texture({ source: new ImageSource({ resource: canvas, autoGarbageCollect: false }) });
        this.paintSprite.texture = this.paintTexture;
      }
      if (!preview || this.lastPaintSession !== painter || previousRevision !== painter.revision) this.paintTexture.source.update();
      this.lastPaintSession = painter;
      this.paintSprite.position.set(-this.design.width / 2, -this.design.height / 2);
      this.paintSprite.width = this.design.width;
      this.paintSprite.height = this.design.height;
    } else if (state.appMode === 'gif-glitch' && this.gpuGlitchEnabled) {
      // Preview and export keep separate sessions: the live timeline runs its
      // own clock, while exports are a function of (t, document state).
      if (preview && !this.gpuGlitchPreview) {
        this.gpuGlitchPreview = new GpuGlitchRenderer(this.renderer, true, gif => this.getGifTextures(gif), this.getGlitchMotionTextures());
        this.root.addChildAt(this.gpuGlitchPreview.container, this.root.getChildIndex(this.glitchSprite) + 1);
      }
      if (!preview && !this.gpuGlitchExport) {
        this.gpuGlitchExport = new GpuGlitchRenderer(this.renderer, false, gif => this.getGifTextures(gif), this.getGlitchMotionTextures());
        this.root.addChildAt(this.gpuGlitchExport.container, this.root.getChildIndex(this.glitchSprite) + 1);
      }
      const glitcher = preview ? this.gpuGlitchPreview! : this.gpuGlitchExport!;
      glitcher.render(state.glitchAssets, state.glitch, t, width, height, this.design);
    } else if (state.appMode === 'gif-glitch') {
      if (preview && !this.glitchPreviewRenderer) this.glitchPreviewRenderer = new CpuGlitchRenderer(true);
      if (!preview && !this.glitchRenderer) this.glitchRenderer = new CpuGlitchRenderer();
      const glitcher = preview ? this.glitchPreviewRenderer! : this.glitchRenderer!;
      const canvas = glitcher.render(state.glitchAssets, state.glitch, t, width, height, this.design);
      if (this.glitchTexture && (this.glitchTexture.source.width !== width || this.glitchTexture.source.height !== height || this.lastGlitchSession !== glitcher)) {
        this.glitchSprite.texture = Texture.EMPTY;
        this.glitchTexture.destroy(true);
        this.glitchTexture = null;
      }
      if (!this.glitchTexture) {
        this.glitchTexture = new Texture({ source: new ImageSource({ resource: canvas, autoGarbageCollect: false }) });
        this.glitchSprite.texture = this.glitchTexture;
      }
      this.glitchTexture.source.update();
      this.lastGlitchSession = glitcher;
      this.glitchSprite.position.set(-this.design.width / 2, -this.design.height / 2);
      this.glitchSprite.width = this.design.width;
      this.glitchSprite.height = this.design.height;
    } else if (state.appMode === 'gif-kaleido') {
      // Preview and export keep separate replay sessions: the live timeline
      // runs its own clock, while exports are a function of (t, document state).
      if (preview && !this.kaleidoPreview) {
        this.kaleidoPreview = new KaleidoGpuRenderer(this.renderer, true, gif => this.getGifTextures(gif), (src, image) => this.getStaticTexture(src, image));
        this.root.addChild(this.kaleidoPreview.container);
      }
      if (!preview && !this.kaleidoExport) {
        this.kaleidoExport = new KaleidoGpuRenderer(this.renderer, false, gif => this.getGifTextures(gif), (src, image) => this.getStaticTexture(src, image));
        this.root.addChild(this.kaleidoExport.container);
      }
      const kaleido = preview ? this.kaleidoPreview! : this.kaleidoExport!;
      kaleido.render(state.kaleidoAssets, state.kaleido, t, width, height, this.design);
    } else if (state.appMode === 'gif-grid') {
      this.syncGrid(t, state);
    } else if (state.appMode === 'rings') {
      this.syncRings(t, state);
    } else if (landscapeVisible) {
      this.syncLandscape(t, state, width, height);
    } else if (gifVoronoiVisible) {
      this.syncGifVoronoi(t, state);
    } else if (tunnelVisible) {
      this.syncTunnel(t, state, width, height);
    } else if (flythroughVisible) {
      this.syncFlythrough(t, state, width, height);
    } else if (mesh3dVisible) {
      this.syncMesh3d(t, state, width, height);
    } else if (symVisible) {
      state.layers.forEach((layer) => this.syncSymmetryLayer(this.symNodes.get(layer.id)!, layer, t));
    } else {
      state.polygonLayers.forEach((poly) => this.syncPolygon(this.polyNodes.get(poly.id)!, poly, t));
    }

    this.syncMasterFx(t, state, width, height);
    this.sweepTextures(state);
  }

  private releaseGlitch() {
    this.gpuGlitchPreview?.destroy();
    this.gpuGlitchPreview = null;
    this.gpuGlitchExport?.destroy();
    this.gpuGlitchExport = null;
    this.glitchMotionTextures?.destroy();
    this.glitchMotionTextures = null;
    this.glitchSprite.texture = Texture.EMPTY;
    this.glitchTexture?.destroy(true);
    this.glitchTexture = null;
    this.glitchPreviewRenderer?.destroy();
    this.glitchPreviewRenderer = null;
    this.lastGlitchSession = null;
    this.glitchRenderer?.destroy();
    this.glitchRenderer = null;
  }

  private releaseKaleido() {
    this.kaleidoPreview?.destroy();
    this.kaleidoPreview = null;
    this.kaleidoExport?.destroy();
    this.kaleidoExport = null;
  }

  private releasePaint() {
    this.gpuPaintPreview?.destroy(); this.gpuPaintPreview = null;
    this.gpuPaintExport?.destroy(); this.gpuPaintExport = null;
    this.paintSprite.texture = Texture.EMPTY;
    this.paintTexture?.destroy(true);
    this.paintTexture = null;
    this.paintPreviewRenderer?.destroy();
    this.paintPreviewRenderer = null;
    this.lastPaintSession = null;
    this.paintRenderer?.destroy();
    this.paintRenderer = null;
  }

  private destroyGridMesh(mesh: MeshSimple) {
    // Geometry belongs to the cell; GIF textures remain shared by the renderer cache.
    mesh.geometry.destroy(true);
    mesh.destroy();
  }

  private clearGridMeshes() {
    this.gridMeshes.forEach(mesh => this.destroyGridMesh(mesh));
    this.gridMeshes = [];
  }

  private syncGrid(t: number, state: RenderState) {
    const items = resolveGrid(state.gridAssets, state.grid, t, this.design);
    const deformable = state.grid.motionPattern === 'directional' || state.grid.motionPattern === 'ripple';
    if (deformable) {
      this.gridSprites.forEach(sprite => sprite.destroy());
      this.gridSprites = [];
    } else {
      this.clearGridMeshes();
    }
    while (this.gridSprites.length > items.length) this.gridSprites.pop()!.destroy();
    while (this.gridMeshes.length > items.length) this.destroyGridMesh(this.gridMeshes.pop()!);
    items.forEach((item, index) => {
      const gif = item.asset.gifData;
      const texture = this.getGifTextures(gif)[getGifFrameIndexAtTime(gif, item.sourceTime, 1)];
      if (item.corners) {
        let mesh = this.gridMeshes[index];
        if (!mesh) {
          mesh = new MeshSimple({
            texture: texture ?? Texture.EMPTY,
            vertices: new Float32Array(8),
            uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
            indices: new Uint32Array([0, 1, 2, 0, 2, 3])
          });
          this.gridMeshes.push(mesh);
          this.gridContainer.addChild(mesh);
        }
        const corners = item.corners;
        mesh.visible = Boolean(texture) && (corners[0].x !== corners[2].x || corners[0].y !== corners[2].y);
        if (!texture) return;
        mesh.texture = texture;
        corners.forEach((point, i) => {
          mesh.vertices[i * 2] = point.x;
          mesh.vertices[i * 2 + 1] = point.y;
        });
        return;
      }
      let sprite = this.gridSprites[index];
      if (!sprite) {
        sprite = new Sprite();
        sprite.anchor.set(0.5);
        this.gridSprites.push(sprite);
        this.gridContainer.addChild(sprite);
      }
      sprite.visible = Boolean(texture);
      if (!texture) return;
      sprite.texture = texture;
      sprite.position.set(item.x, item.y);
      sprite.width = item.width;
      sprite.height = item.height;
      sprite.rotation = 0;
      sprite.alpha = 1;
    });
  }

  private syncRings(t: number, state: RenderState) {
    const items = resolveRings(state.ringsAssets, state.rings, t);
    while (this.ringsSprites.length > items.length) this.ringsSprites.pop()!.destroy();
    items.forEach((item, index) => {
      let sprite = this.ringsSprites[index];
      if (!sprite) {
        sprite = new Sprite();
        sprite.anchor.set(0.5);
        this.ringsSprites.push(sprite);
        this.ringsContainer.addChild(sprite);
      }
      const gif = item.asset.gifData;
      const texture = gif
        ? this.getGifTextures(gif)[getGifFrameIndexAtTime(gif, item.sourceTime, 1)]
        : this.getStaticTexture(item.asset.src);
      sprite.visible = Boolean(texture);
      if (!texture) return;
      sprite.texture = texture;
      sprite.position.set(item.x, item.y);
      sprite.width = item.width;
      sprite.height = item.height;
      sprite.rotation = item.rotation;
      sprite.alpha = item.alpha;
    });
  }

  // ------------------------------------------------------------ GIF landscape

  private syncLandscape(t: number, state: RenderState, width: number, height: number) {
    if (!this.landscapeRenderer) {
      if (!this.landscapeLoading) {
        this.landscapeLoading = import('./landscapeRenderer')
          .then(mod => {
            if (this.destroyed) return;
            this.landscapeRenderer = mod.LandscapeRenderer.create();
          })
          .finally(() => {
            this.landscapeLoading = null;
          });
      }
      return;
    }
    const canvas = this.landscapeRenderer.renderToCanvas(
      t,
      state.landscapeTerrainAssets,
      state.landscapeSkySources,
      state.landscape,
      width,
      height,
      this.design
    );
    // A resized CanvasSource keeps sampling its first upload's size, so a new
    // output size (export resolution or canvas aspect) gets a fresh texture.
    if (!this.landscapeTexture || this.landscapeTexW !== width || this.landscapeTexH !== height) {
      this.landscapeTexture?.destroy(true);
      this.landscapeTexture = new Texture({ source: new CanvasSource({ resource: canvas, width, height }) });
      this.landscapeSprite.texture = this.landscapeTexture;
    }
    this.landscapeTexW = width;
    this.landscapeTexH = height;
    this.landscapeTexture.source.update();
    this.landscapeSprite.position.set(0, 0);
    this.landscapeSprite.width = width;
    this.landscapeSprite.height = height;
  }

  // ---------------------------------------------------------- GIF Voronoi

  private createGifVoronoiCellNode(): GifVoronoiCellNode {
    const wrapper = new Container();
    const content = new Container();
    const sprite = new TilingSprite({ texture: Texture.EMPTY, width: 1, height: 1 });
    const fill = new Sprite(Texture.WHITE);
    const maskG = new Graphics();
    fill.anchor.set(0.5);
    content.addChild(fill, sprite);
    content.mask = maskG;
    // The mask has to be in the scene graph or Pixi never updates its
    // transform: it stays at the render group's origin while the content sits
    // under the centred `root`, so the two never overlap and every cell is
    // clipped away. As a sibling of the content it shares the untransformed
    // design space the cell polygon was built in.
    wrapper.addChild(content, maskG);
    return { wrapper, content, sprite, fill, maskG };
  }

  private syncGifVoronoi(t: number, state: RenderState) {
    const config = state.gifVoronoi;
    const stageBounds = {
      minX: -this.design.width / 2,
      minY: -this.design.height / 2,
      maxX: this.design.width / 2,
      maxY: this.design.height / 2
    };
    // Cell masks and gutters are cached by this key, so it must include the
    // frame size: an aspect switch re-lays out the cells and needs fresh masks.
    const geometryKey = `${this.design.width}x${this.design.height}|${gifVoronoiGeometryFrameKey(config, t)}`;
    const geometryChanged = geometryKey !== this.gifVoronoiGeometryKey;
    const layoutKey = [
      this.design.width,
      this.design.height,
      geometryKey,
      config.arrangement,
      config.occupancy,
      config.blankFill,
      config.blankColor,
      config.palette.join(','),
      state.gifVoronoiAssets.map(asset => asset.id).join(',')
    ].join('|');
    const layoutChanged = layoutKey !== this.gifVoronoiLayoutKey;
    if (layoutChanged) {
      this.gifVoronoiLayout = buildGifVoronoiLayout(state.gifVoronoiAssets, config, stageBounds, t);
      this.gifVoronoiLayoutKey = layoutKey;
    }

    let nodeCreated = false;
    while (this.gifVoronoiNodes.length < this.gifVoronoiLayout.length) {
      const node = this.createGifVoronoiCellNode();
      this.gifVoronoiNodes.push(node);
      this.gifVoronoiContainer.addChild(node.wrapper);
      nodeCreated = true;
    }
    while (this.gifVoronoiNodes.length > this.gifVoronoiLayout.length) {
      const node = this.gifVoronoiNodes.pop()!;
      node.wrapper.destroy({ children: true });
    }

    const needsRedrawGeometry = geometryChanged || nodeCreated;
    if (geometryChanged) {
      this.gifVoronoiGeometryKey = geometryKey;
    }

    for (let index = 0; index < this.gifVoronoiLayout.length; index++) {
      const cell = this.gifVoronoiLayout[index];
      const node = this.gifVoronoiNodes[index];
      if (needsRedrawGeometry) {
        node.maskG.clear().poly(cell.points, true).fill(0xffffff);
      }

      node.fill.position.set(
        (cell.bounds.minX + cell.bounds.maxX) / 2,
        (cell.bounds.minY + cell.bounds.maxY) / 2
      );
      node.fill.width = cell.bounds.maxX - cell.bounds.minX;
      node.fill.height = cell.bounds.maxY - cell.bounds.minY;

      if (cell.asset) {
        const sourceTime = gifVoronoiSourceTime(cell, config, t, stageBounds);
        const frameIndex = getGifFrameIndexAtTime(cell.asset.gifData, sourceTime, 1);
        const textures = this.getGifTextures(cell.asset.gifData);
        const texture = this.mirroredTexture(textures[frameIndex] ?? Texture.EMPTY, config.textureTiling);
        const rect = gifVoronoiCoverRect(
          cell.asset.width,
          cell.asset.height,
          cell.bounds,
          config.coverZoom,
          config.coverOffsetX,
          config.coverOffsetY
        );
        node.sprite.visible = true;
        node.fill.visible = false;
        node.sprite.texture = texture;
        node.sprite.position.set(cell.bounds.minX, cell.bounds.minY);
        node.sprite.width = cell.bounds.maxX - cell.bounds.minX;
        node.sprite.height = cell.bounds.maxY - cell.bounds.minY;
        const angle = (config.textureRotation ?? 0) * DEG;
        node.sprite.tileScale.set(rect.width / cell.asset.width, rect.height / cell.asset.height);
        node.sprite.tileRotation = angle;
        node.sprite.tilePosition.set(
          rect.x + rect.width / 2 - cell.bounds.minX - Math.cos(angle) * rect.width / 2 + Math.sin(angle) * rect.height / 2,
          rect.y + rect.height / 2 - cell.bounds.minY - Math.sin(angle) * rect.width / 2 - Math.cos(angle) * rect.height / 2
        );
      } else {
        node.sprite.visible = false;
        node.fill.visible = cell.blankColor !== null;
        if (cell.blankColor) node.fill.tint = cell.blankColor;
        node.fill.alpha = clamp01(config.blankOpacity);
      }
    }

    const gutterKey = `${geometryKey}|${config.gutterWidth}|${config.gutterColor}`;
    if (gutterKey !== this.gifVoronoiGutterKey) {
      this.gifVoronoiGutterG.clear();
      if (config.gutterWidth > 0) {
        for (const cell of this.gifVoronoiLayout) {
          this.gifVoronoiGutterG.poly(cell.points, true).stroke({
            width: config.gutterWidth,
            color: config.gutterColor,
            join: 'round'
          });
        }
      }
      this.gifVoronoiGutterKey = gutterKey;
    }

    if (
      this.gifVoronoiGutterG.parent === this.gifVoronoiContainer &&
      this.gifVoronoiContainer.getChildIndex(this.gifVoronoiGutterG) !==
        this.gifVoronoiContainer.children.length - 1
    ) {
      this.gifVoronoiContainer.setChildIndex(
        this.gifVoronoiGutterG,
        this.gifVoronoiContainer.children.length - 1
      );
    }
  }

  // --------------------------------------------------------------- GIF tunnel

  private syncTunnel(t: number, state: RenderState, width: number, height: number) {
    if (!this.tunnelRenderer) {
      if (!this.tunnelLoading) {
        this.tunnelLoading = import('./tunnelRenderer')
          .then((mod) => {
            if (this.destroyed) return;
            this.tunnelRenderer = mod.TunnelRenderer.create();
          })
          .finally(() => {
            this.tunnelLoading = null;
          });
      }
      return;
    }

    const canvas = this.tunnelRenderer.renderToCanvas(
      t,
      state.tunnelAssets,
      state.tunnel,
      width,
      height
    );
    // A resized CanvasSource keeps sampling its first upload's size, so a new
    // output size (export resolution or canvas aspect) gets a fresh texture.
    if (!this.tunnelTexture || this.tunnelTexW !== width || this.tunnelTexH !== height) {
      this.tunnelTexture?.destroy(true);
      this.tunnelTexture = new Texture({ source: new CanvasSource({ resource: canvas, width, height }) });
      this.tunnelSprite.texture = this.tunnelTexture;
    }
    this.tunnelTexW = width;
    this.tunnelTexH = height;
    this.tunnelTexture.source.update();
    this.tunnelSprite.position.set(0, 0);
    this.tunnelSprite.width = width;
    this.tunnelSprite.height = height;
  }

  // ----------------------------------------------------------- flythrough mode

  private syncFlythrough(t: number, state: RenderState, width: number, height: number) {
    if (!this.flythroughRenderer) {
      if (!this.flythroughLoading) {
        this.flythroughLoading = import('./flythroughRenderer').then((mod) => {
          if (this.destroyed) return;
          this.flythroughRenderer = mod.FlythroughRenderer.create();
        });
      }
      return;
    }

    const canvas = this.flythroughRenderer.renderToCanvas(
      t,
      state.flythroughAssets,
      state.flythrough,
      width,
      height
    );
    // A resized CanvasSource keeps sampling its first upload's size, so a new
    // output size (export resolution or canvas aspect) gets a fresh texture.
    if (!this.flythroughTexture || this.flythroughTexW !== width || this.flythroughTexH !== height) {
      this.flythroughTexture?.destroy(true);
      this.flythroughTexture = new Texture({ source: new CanvasSource({ resource: canvas, width, height }) });
      this.flythroughSprite.texture = this.flythroughTexture;
    }
    this.flythroughTexW = width;
    this.flythroughTexH = height;
    this.flythroughTexture.source.update();
    this.flythroughSprite.position.set(0, 0);
    this.flythroughSprite.width = width;
    this.flythroughSprite.height = height;
  }

  // -------------------------------------------------------------------- 3D mode

  /**
   * Renders the 3D scene into its own offscreen canvas (threeRenderer.ts)
   * and composites that canvas as a single full-frame sprite, so the 3D
   * output still passes through the Master FX filter stack below. The
   * sprite is flipped vertically because Three renders with a standard
   * Y-up camera while the rest of this app treats +Y as down — see
   * threeRenderer.ts's module comment for why the flip lives here instead
   * of inside the 3D scene's own transforms.
   */
  private syncMesh3d(t: number, state: RenderState, width: number, height: number) {
    if (!this.three) {
      if (!this.threeLoading) {
        this.threeLoading = import('./threeRenderer').then((mod) => {
          if (this.destroyed) return;
          this.three = mod.ThreeSceneRenderer.create();
        });
      }
      // Still loading three.js: nothing to composite yet this frame, the
      // sprite just keeps showing nothing (Texture.EMPTY) until it resolves.
      return;
    }
    const canvas = this.three.renderToCanvas(t, state.mesh3dLayers, state.camera3d, width, height);

    // A resized CanvasSource keeps sampling its first upload's size, so a new
    // output size (export resolution or canvas aspect) gets a fresh texture.
    if (!this.mesh3dTexture || this.mesh3dTexW !== width || this.mesh3dTexH !== height) {
      this.mesh3dTexture?.destroy(true);
      this.mesh3dTexture = new Texture({ source: new CanvasSource({ resource: canvas, width, height }) });
      this.mesh3dSprite.texture = this.mesh3dTexture;
    }
    this.mesh3dTexW = width;
    this.mesh3dTexH = height;
    this.mesh3dTexture.source.update();

    this.mesh3dSprite.anchor.set(0.5);
    this.mesh3dSprite.position.set(width / 2, height / 2);
    this.mesh3dSprite.width = width;
    this.mesh3dSprite.height = height;
    // Assign the flip absolutely, never as `*= -1`: Pixi's width/height
    // setters preserve the existing scale sign, so a relative flip toggles
    // on and off once per sync and makes the composite alternate between
    // upright and mirrored frames.
    this.mesh3dSprite.scale.y = -Math.abs(this.mesh3dSprite.scale.y);
  }

  private syncMasterFx(t: number, state: RenderState, width: number, height: number) {
    const fx = state.masterFx;
    if (!fx || !fx.enabled) {
      if (this.stage.filters && (this.stage.filters as Filter[]).length > 0) {
        this.stage.filters = [];
      }
      return;
    }

    const activeFilters: Filter[] = [];

    // 1. Duotone / Color Gradient Map
    if (fx.duotoneEnabled && fx.duotoneIntensity > 0) {
      this.duotoneFilter.setColors(fx.duotoneShadowColor, fx.duotoneHighlightColor, fx.duotoneIntensity);
      activeFilters.push(this.duotoneFilter);
    }

    // 2. Color Adjustments
    if (fx.colorAdjustEnabled) {
      const hue = applyMotion(fx.hueRotate, fx.motionHueRotate, t);
      const hasAdjustment = fx.brightness !== 0 || fx.contrast !== 0 || fx.saturation !== 0 || hue !== 0;
      if (hasAdjustment) {
        this.colorMatrixFilter.reset();
        if (fx.brightness !== 0) {
          this.colorMatrixFilter.brightness(Math.max(0, 1 + fx.brightness), false);
        }
        if (fx.contrast !== 0) {
          this.colorMatrixFilter.contrast(fx.contrast, false);
        }
        if (fx.saturation > 0) {
          this.colorMatrixFilter.saturate(fx.saturation * 2, false);
        } else if (fx.saturation < 0) {
          this.colorMatrixFilter.desaturate();
        }
        if (hue !== 0) {
          this.colorMatrixFilter.hue(hue, false);
        }
        activeFilters.push(this.colorMatrixFilter);
      }
    }

    // 3. Bloom / Soft Glow
    if (fx.bloomEnabled && fx.bloomStrength > 0) {
      this.blurFilter.strength = fx.bloomStrength * (width / this.design.width);
      this.blurFilter.quality = fx.bloomQuality || 3;
      activeFilters.push(this.blurFilter);
    }

    // Smudge sits after bloom (the only non-pointwise pass before it) so the
    // 2D path, which smudges first in its pixel pass, composes identically.
    if (fx.smudgeEnabled) {
      const smudge = resolveSmudgeParams(fx, t, width / this.design.width);
      if (isSmudgeActive(smudge)) {
        this.smudgeFilter.setParams(smudge);
        activeFilters.push(this.smudgeFilter);
      }
    }

    // 4. RGB Split / Chromatic Aberration
    if (fx.rgbSplitEnabled) {
      const offsetPx = applyMotion(fx.rgbSplitOffset, fx.motionRgbSplitOffset, t) * (width / this.design.width);
      const angleRad = (fx.rgbSplitAngle * Math.PI) / 180;
      const dx = (Math.cos(angleRad) * offsetPx) / width;
      const dy = (Math.sin(angleRad) * offsetPx) / height;
      this.rgbSplitFilter.setOffset(dx, dy);
      activeFilters.push(this.rgbSplitFilter);
    }

    // 5. CRT Scanlines
    if (fx.scanlinesEnabled && fx.scanlinesOpacity > 0) {
      const scanTime = (t * (fx.scanlinesSpeed ?? 0.5)) % 1000;
      this.scanlinesFilter.setParams(fx.scanlinesCount || 360, fx.scanlinesOpacity, scanTime);
      activeFilters.push(this.scanlinesFilter);
    }

    // 6. Film Grain / Noise
    if (fx.noiseEnabled && fx.noiseAmount > 0) {
      this.noiseFilter.noise = fx.noiseAmount;
      this.noiseFilter.seed = (t * (fx.noiseSpeed ?? 1) * 10) % 1000;
      activeFilters.push(this.noiseFilter);
    }

    const currentFilters = (this.stage.filters as Filter[]) || [];
    let filtersChanged = currentFilters.length !== activeFilters.length;
    if (!filtersChanged) {
      for (let i = 0; i < activeFilters.length; i++) {
        if (currentFilters[i] !== activeFilters[i]) {
          filtersChanged = true;
          break;
        }
      }
    }
    if (filtersChanged) {
      this.stage.filters = activeFilters;
    }
  }

  private layout(width: number, height: number, bgColor: string) {
    if (this.bgW !== width || this.bgH !== height || this.bgColor !== bgColor) {
      this.bg.clear().rect(0, 0, width, height).fill(bgColor);
      this.bgW = width;
      this.bgH = height;
      this.bgColor = bgColor;
    }
    this.root.position.set(width / 2, height / 2);
    this.root.scale.set(width / this.design.width, height / this.design.height);
  }

  private reconcileSymNodes(layers: Layer[]) {
    const ids = new Set(layers.map((l) => l.id));
    for (const [id, node] of this.symNodes) {
      if (!ids.has(id)) {
        node.container.destroy({ children: true });
        this.symNodes.delete(id);
      }
    }
    for (const layer of layers) {
      if (!this.symNodes.has(layer.id)) {
        const container = new Container();
        this.symNodes.set(layer.id, { container, sprites: [], shards: [], voronoiKey: '', voronoiCells: [] });
      }
    }
    const order = layers.map((l) => l.id).join('\n');
    if (order !== this.symOrder) {
      this.symContainer.removeChildren();
      layers.forEach((l) => this.symContainer.addChild(this.symNodes.get(l.id)!.container));
      this.symOrder = order;
    }
  }

  private reconcilePolyNodes(polys: PolygonLayer[]) {
    const ids = new Set(polys.map((p) => p.id));
    for (const [id, node] of this.polyNodes) {
      if (!ids.has(id)) {
        node.container.destroy({ children: true });
        this.polyNodes.delete(id);
      }
    }
    for (const poly of polys) {
      if (!this.polyNodes.has(poly.id)) {
        this.polyNodes.set(poly.id, this.createPolygonNode());
      }
    }
    const order = polys.map((p) => p.id).join('\n');
    if (order !== this.polyOrder) {
      this.polyContainer.removeChildren();
      polys.forEach((p) => this.polyContainer.addChild(this.polyNodes.get(p.id)!.container));
      this.polyOrder = order;
    }
  }

  private createPolygonNode(): PolygonNode {
    const container = new Container();
    return {
      container, instances: [], voronoiShards: [], voronoiKey: '', voronoiCells: [],
      pointsRef: null, brushRef: null, fillColor: undefined, strokeColor: undefined, strokeWidth: -1
    };
  }

  // Tilers cover the whole frame with their origin on its top-left, matching
  // Canvas 2D pattern space; an aspect switch must resize existing ones.
  private fitTilerToFrame(tiler: TilingSprite) {
    const { width, height } = this.design;
    if (tiler.width !== width || tiler.height !== height) {
      tiler.width = width;
      tiler.height = height;
      tiler.position.set(-width / 2, -height / 2);
    }
  }

  private createPolygonInstanceNode(): PolygonInstanceNode {
    const wrapper = new Container();
    const tiler = new TilingSprite({ texture: Texture.EMPTY, width: this.design.width, height: this.design.height });
    // Cover the full canvas; local origin lands on the canvas top-left so the
    // tile transform matches the Canvas 2D pattern space exactly.
    tiler.position.set(-this.design.width / 2, -this.design.height / 2);
    const borderG = new Graphics();
    const maskG = new Graphics();
    const fillG = new Graphics();
    const strokeG = new Graphics();
    tiler.mask = maskG;
    wrapper.addChild(borderG, tiler, fillG, maskG, strokeG);
    return { wrapper, borderG, tiler, maskG, fillG, strokeG };
  }

  // ------------------------------------------------------------ symmetry mode

  private syncSymmetryLayer(node: SymmetryNode, layer: Layer, t: number) {
    let texture: Texture | null = null;
    if (!layer.hidden) {
      if (layer.gifData) {
        const idx = getGifFrameIndexAtTime(layer.gifData, t, layer.gifSpeed ?? 1);
        if (idx >= 0) {
          const textures = this.getGifTextures(layer.gifData);
          texture = textures[Math.min(idx, textures.length - 1)] ?? null;
        }
      }
      if (!texture) texture = this.getStaticTexture(layer.src);
    }
    node.container.visible = texture !== null;
    if (!texture) return;

    if (layer.symmetry === 'voronoi') {
      this.syncSymmetryVoronoi(node, layer, texture, t);
      while (node.sprites.length > 0) node.sprites.pop()!.destroy();
      return;
    }
    while (node.shards.length > 0) node.shards.pop()!.wrapper.destroy({ children: true });

    const instances = getInstances(layer, t);
    while (node.sprites.length < instances.length) {
      const sp = new Sprite();
      sp.anchor.set(0.5);
      node.sprites.push(sp);
      node.container.addChild(sp);
    }
    while (node.sprites.length > instances.length) {
      node.sprites.pop()!.destroy();
    }
    for (let i = 0; i < instances.length; i++) {
      const inst = instances[i];
      const sp = node.sprites[i];
      sp.texture = texture;
      sp.position.set(inst.x, inst.y);
      sp.rotation = inst.rotation * DEG;
      sp.scale.set(inst.scaleX, inst.scaleY);
      sp.alpha = clamp01(inst.opacity);
      sp.blendMode = toBlendMode(inst.blendMode);
    }
  }

  /**
   * Voronoi for an image layer shatters the sprite into masked shards
   * rather than tiling a pattern (Layer has no tiling concept, unlike
   * PolygonLayer). Each shard is a wrapper containing both the sprite and
   * its cell mask, displaced together a small deterministic amount along
   * its own phase — a "shattered glass" mosaic, matching the Canvas 2D path.
   */
  private syncSymmetryVoronoi(node: SymmetryNode, layer: Layer, texture: Texture, t: number) {
    const m = getModulatedLayer(layer, t);
    const { w, h } = getLayerSize(layer);
    const halfW = (w * Math.abs(m.scaleX)) / 2;
    const halfH = (h * Math.abs(m.scaleY)) / 2;
    const bounds = { minX: m.x - halfW, minY: m.y - halfH, maxX: m.x + halfW, maxY: m.y + halfH };

    const params = resolveSymmetryParams(layer.symmetryParams);
    const key = `${bounds.minX}|${bounds.minY}|${bounds.maxX}|${bounds.maxY}|${params.voronoiCells}|${params.voronoiSeed}`;
    let needsRedraw = node.voronoiKey !== key;
    if (needsRedraw) {
      node.voronoiCells = getVoronoiCells(bounds, params.voronoiCells, params.voronoiSeed);
      node.voronoiKey = key;
    }
    const cells = node.voronoiCells;

    while (node.shards.length < cells.length) {
      const wrapper = new Container();
      const sprite = new Sprite();
      sprite.anchor.set(0.5);
      const maskG = new Graphics();
      wrapper.addChild(sprite, maskG);
      sprite.mask = maskG;
      node.shards.push({ wrapper, sprite, maskG });
      node.container.addChild(wrapper);
      needsRedraw = true;
    }
    while (node.shards.length > cells.length) {
      node.shards.pop()!.wrapper.destroy({ children: true });
    }

    const jitter = params.voronoiPhaseVariation * 30;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const shard = node.shards[i];
      const angle = cell.phase * Math.PI * 2;
      const dx = Math.cos(angle) * jitter * cell.phase;
      const dy = Math.sin(angle) * jitter * cell.phase;

      shard.wrapper.position.set(dx, dy);
      shard.wrapper.alpha = clamp01(m.opacity);
      shard.wrapper.blendMode = toBlendMode(m.blendMode);
      if (needsRedraw) {
        shard.maskG.clear().poly(cell.points, true).fill(0xffffff);
      }
      shard.sprite.texture = texture;
      shard.sprite.position.set(m.x, m.y);
      shard.sprite.rotation = m.rotation * DEG;
      shard.sprite.scale.set(m.scaleX, m.scaleY);
    }
  }

  // ------------------------------------------------------------- polygon mode

  private syncPolygon(node: PolygonNode, polygon: PolygonLayer, t: number) {
    // A brush stroke before its draw-on starts has no geometry yet.
    const visible = !polygon.hidden && !!polygon.points && isPolygonShapeRenderable(polygon)
      && !(polygon.brush && getBrushDrawOnProgress(polygon.brush, t) <= 0);
    node.container.visible = visible;
    if (!visible) return;

    node.container.alpha = clamp01(polygon.opacity);
    node.container.blendMode = toBlendMode(polygon.blendMode);

    let texture: Texture | null = null;
    if (polygon.gifData) {
      const idx = getGifFrameIndexAtTime(polygon.gifData, t, polygon.gifSpeed ?? 1);
      if (idx >= 0) {
        const textures = this.getGifTextures(polygon.gifData);
        texture = textures[Math.min(idx, textures.length - 1)] ?? null;
      }
    }
    if (!texture && polygon.src) texture = this.getStaticTexture(polygon.src);
    if (texture) texture = this.mirroredTexture(texture, polygon.textureTiling);

    const points = getDeformedPoints(polygon, t);
    // Vertex noise makes `points` a fresh array every frame even when the
    // source `polygon.points` reference hasn't changed, so the reference
    // check alone can't detect it — force a redraw every frame while it's
    // actively animating (Canvas 2D redraws every frame regardless, so this
    // only affects the cached-geometry Pixi path).
    const isAnimatingVertices = !!polygon.vertexNoise && polygon.vertexNoise.type !== 'none';
    const brush = polygon.brush;
    const shapeChanged = isAnimatingVertices || node.pointsRef !== polygon.points
      || node.brushRef !== (brush ?? null) || (!!brush && isBrushAnimated(brush));
    const fillColor = polygon.fillColor || '#6366f1';
    // Brush pieces are only rebuilt when some Graphics below actually redraws.
    let shapeCache: PolygonPoint[][] | null = null;
    const shape = () => (shapeCache ??= brush ? getBrushPieces(points, brush, t) : [points]);

    if ((polygon.symmetry ?? 'none') === 'voronoi') {
      this.syncPolygonVoronoi(node, polygon, shape, texture, t, shapeChanged);
      while (node.instances.length > 0) node.instances.pop()!.wrapper.destroy({ children: true });
      node.pointsRef = polygon.points;
      node.brushRef = brush ?? null;
      node.fillColor = fillColor;
      node.strokeColor = polygon.strokeColor;
      node.strokeWidth = polygon.strokeWidth;
      return;
    }
    while (node.voronoiShards.length > 0) node.voronoiShards.pop()!.outer.destroy({ children: true });

    let geometryChanged = shapeChanged;
    let styleChanged = geometryChanged || node.fillColor !== fillColor;
    let strokeChanged = geometryChanged || node.strokeColor !== polygon.strokeColor || node.strokeWidth !== polygon.strokeWidth;

    const transforms = getPolygonSymmetryTransforms(polygon);
    while (node.instances.length < transforms.length) {
      const inst = this.createPolygonInstanceNode();
      node.instances.push(inst);
      node.container.addChild(inst.wrapper);
      // A freshly created instance's Graphics are empty regardless of
      // whether the polygon's own data changed this frame — force its
      // first draw.
      geometryChanged = true;
      styleChanged = true;
      strokeChanged = true;
    }
    while (node.instances.length > transforms.length) {
      node.instances.pop()!.wrapper.destroy({ children: true });
    }

    const origin = resolveSymmetryParams(polygon.symmetryParams);
    const scaleVal = Math.max(0.01, applyMotion(polygon.textureScale ?? 1, polygon.motionTextureScale, t));
    const rotationVal = applyMotion(polygon.textureRotation ?? 0, polygon.motionTextureRotation, t);
    const anchor = getPatternAnchor(this.design);
    const offsetX = anchor.x + applyMotion(polygon.textureOffsetX ?? 0, polygon.motionTextureOffsetX, t);
    const offsetY = anchor.y + applyMotion(polygon.textureOffsetY ?? 0, polygon.motionTextureOffsetY, t);
    const hasStroke = polygon.strokeWidth > 0 && !!polygon.strokeColor && polygon.strokeColor !== 'transparent';
    let borderCache: PolygonPoint[][] | null = null;
    const border = () => (borderCache ??= brush ? getBrushPieces(points, brush, t, polygon.strokeWidth) : []);

    for (let i = 0; i < transforms.length; i++) {
      const tr = transforms[i];
      const inst = node.instances[i];

      // Rigid transform around the symmetry origin — pivot and position at
      // the same point cancel translation, leaving only rotate/mirror/scale
      // around it, matching the Canvas 2D wrapping transform exactly.
      inst.wrapper.pivot.set(origin.originX, origin.originY);
      inst.wrapper.position.set(origin.originX, origin.originY);
      inst.wrapper.rotation = tr.rotationDeg * DEG;
      inst.wrapper.scale.set((tr.mirrorX ? -1 : 1) * tr.scaleMult, (tr.mirrorY ? -1 : 1) * tr.scaleMult);

      if (geometryChanged) {
        fillRings(inst.maskG, shape(), 0xffffff);
      }

      if (texture) {
        inst.tiler.visible = true;
        inst.fillG.visible = false;
        this.fitTilerToFrame(inst.tiler);
        inst.tiler.texture = texture;
        inst.tiler.tileScale.set(scaleVal, scaleVal);
        inst.tiler.tileRotation = rotationVal * DEG;
        inst.tiler.tilePosition.set(offsetX, offsetY);
      } else {
        inst.tiler.visible = false;
        inst.fillG.visible = true;
        if (styleChanged) {
          fillRings(inst.fillG, shape(), fillColor);
        }
      }

      if (strokeChanged) {
        inst.strokeG.clear();
        inst.borderG.clear();
        if (hasStroke && brush) {
          fillRings(inst.borderG, border(), polygon.strokeColor);
        } else if (hasStroke) {
          inst.strokeG.poly(points, true).stroke({
            width: polygon.strokeWidth,
            color: polygon.strokeColor,
            join: 'round'
          });
        }
      }
    }

    node.pointsRef = polygon.points;
    node.brushRef = brush ?? null;
    node.fillColor = fillColor;
    node.strokeColor = polygon.strokeColor;
    node.strokeWidth = polygon.strokeWidth;
  }

  private createPolygonVoronoiShardNode(): PolygonVoronoiShardNode {
    // Two nested container masks: outer clips to the parent shape, inner
    // clips to this cell — Pixi composes nested masks through the render
    // pipeline automatically, so their intersection needs no polygon-
    // polygon boolean math (same idea as chaining two ctx.clip() calls).
    const outer = new Container();
    const parentMaskG = new Graphics();
    const inner = new Container();
    const cellMaskG = new Graphics();
    const tiler = new TilingSprite({ texture: Texture.EMPTY, width: this.design.width, height: this.design.height });
    tiler.position.set(-this.design.width / 2, -this.design.height / 2);
    const fillG = new Graphics();
    const strokeG = new Graphics();

    inner.addChild(tiler, fillG, strokeG, cellMaskG);
    inner.mask = cellMaskG;
    outer.addChild(parentMaskG, inner);
    outer.mask = parentMaskG;

    return { outer, parentMaskG, inner, cellMaskG, tiler, fillG, strokeG };
  }

  /**
   * Voronoi is a subdivision/masking effect, not a repeat-and-transform
   * one, so it bypasses getPolygonSymmetryTransforms entirely: each shard
   * is its own two-level-masked node (parent shape ∩ cell), textured with
   * the same pattern at a small deterministic per-cell phase offset.
   */
  private syncPolygonVoronoi(
    node: PolygonNode,
    polygon: PolygonLayer,
    shape: () => PolygonPoint[][],
    texture: Texture | null,
    t: number,
    shapeChanged: boolean
  ) {
    // Voronoi cells follow the rendered shape's bounds every frame, so the
    // shape is always resolved here (Canvas 2D does the same).
    const { minX, minY, maxX, maxY } = getPiecesBounds(shape());
    const params = resolveSymmetryParams(polygon.symmetryParams);
    const key = `${minX}|${minY}|${maxX}|${maxY}|${params.voronoiCells}|${params.voronoiSeed}`;
    let cellsChanged = node.voronoiKey !== key;
    if (cellsChanged) {
      node.voronoiCells = getVoronoiCells({ minX, minY, maxX, maxY }, params.voronoiCells, params.voronoiSeed);
      node.voronoiKey = key;
    }
    const cells = node.voronoiCells;

    while (node.voronoiShards.length < cells.length) {
      const shard = this.createPolygonVoronoiShardNode();
      node.voronoiShards.push(shard);
      node.container.addChild(shard.outer);
      cellsChanged = true;
    }
    while (node.voronoiShards.length > cells.length) {
      node.voronoiShards.pop()!.outer.destroy({ children: true });
    }

    const shapeNeedsRedraw = shapeChanged || cellsChanged;
    const scaleVal = Math.max(0.01, applyMotion(polygon.textureScale ?? 1, polygon.motionTextureScale, t));
    const rotationVal = applyMotion(polygon.textureRotation ?? 0, polygon.motionTextureRotation, t);
    const anchor = getPatternAnchor(this.design);
    const baseOffsetX = anchor.x + applyMotion(polygon.textureOffsetX ?? 0, polygon.motionTextureOffsetX, t);
    const baseOffsetY = anchor.y + applyMotion(polygon.textureOffsetY ?? 0, polygon.motionTextureOffsetY, t);
    const fillColor = polygon.fillColor || '#6366f1';
    const hasStroke = polygon.strokeWidth > 0 && !!polygon.strokeColor && polygon.strokeColor !== 'transparent';
    const spread = 400 * params.voronoiPhaseVariation;

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const shard = node.voronoiShards[i];

      if (shapeNeedsRedraw) {
        fillRings(shard.parentMaskG, shape(), 0xffffff);
      }
      if (cellsChanged) {
        shard.cellMaskG.clear().poly(cell.points, true).fill(0xffffff);
      }

      if (texture) {
        shard.tiler.visible = true;
        shard.fillG.visible = false;
        this.fitTilerToFrame(shard.tiler);
        shard.tiler.texture = texture;
        shard.tiler.tileScale.set(scaleVal, scaleVal);
        shard.tiler.tileRotation = rotationVal * DEG;
        const phaseX = (cell.phase - 0.5) * spread;
        const phaseY = (((cell.phase * 7.3) % 1) - 0.5) * spread;
        shard.tiler.tilePosition.set(baseOffsetX + phaseX, baseOffsetY + phaseY);
      } else {
        shard.tiler.visible = false;
        shard.fillG.visible = true;
        if (cellsChanged) {
          shard.fillG.clear().poly(cell.points, true).fill(fillColor);
        }
      }

      if (cellsChanged) {
        shard.strokeG.clear();
        if (hasStroke) {
          shard.strokeG.poly(cell.points, true).stroke({
            width: polygon.strokeWidth,
            color: polygon.strokeColor,
            join: 'round'
          });
        }
      }
    }
  }

  // ----------------------------------------------------------------- textures

  private getGifTextures(gif: GifData): Texture[] {
    let arr = this.gifTextures.get(gif);
    if (!arr) {
      arr = gif.frames.map(
        (f) => new Texture({ source: new ImageSource({ resource: f.image as ImageBitmap, autoGarbageCollect: false }) })
      );
      this.gifTextures.set(gif, arr);
    }
    return arr;
  }

  private getGlitchMotionTextures(): GlitchMotionTextures {
    this.glitchMotionTextures ??= new GlitchMotionTextures();
    return this.glitchMotionTextures;
  }

  private getStaticTexture(src?: string, image?: HTMLImageElement): Texture | null {
    if (!src) return null;
    const cached = this.staticTextures.get(src);
    if (cached) return cached;
    const img = image ?? getCachedImage(src);
    if (!img) return null; // not decoded yet; retried next frame
    const tex = new Texture({ source: new ImageSource({ resource: img, autoGarbageCollect: false }) });
    this.staticTextures.set(src, tex);
    return tex;
  }

  /**
   * GPU memory doesn't garbage-collect itself: destroy textures whose source
   * layer no longer exists in the document. The underlying ImageBitmaps are
   * left intact, so undoing a delete rebuilds textures from them.
   */
  private mirroredTexture(texture: Texture, mode: TextureTiling = 'repeat'): Texture {
    if (mode === 'repeat' || mode === 'clamp' || texture === Texture.EMPTY) return texture;
    let modes = this.mirroredTextures.get(texture);
    if (!modes) {
      modes = new Map();
      this.mirroredTextures.set(texture, modes);
    }
    let mirrored = modes.get(mode);
    if (!mirrored) {
      const source = mirroredTextureSource(texture.source.resource, mode);
      if (!(source instanceof HTMLCanvasElement)) throw new Error('Mirrored texture must be a canvas.');
      mirrored = new Texture({ source: new ImageSource({ resource: source, autoGarbageCollect: false }) });
      modes.set(mode, mirrored);
    }
    return mirrored;
  }

  private sweepTextures(state: RenderState) {
    const gifs = new Set<GifData>();
    const srcs = new Set<string>();
    for (const l of state.layers) {
      if (l.gifData) gifs.add(l.gifData);
      if (l.src) srcs.add(l.src);
    }
    for (const p of state.polygonLayers) {
      if (p.gifData) gifs.add(p.gifData);
      if (p.src) srcs.add(p.src);
    }
    for (const asset of state.appMode === 'gif-grid' ? state.gridAssets : []) {
      gifs.add(asset.gifData);
      srcs.add(asset.src);
    }
    for (const asset of state.appMode === 'gif-glitch' ? state.glitchAssets : []) {
      gifs.add(asset.gifData);
      srcs.add(asset.src);
    }
    for (const asset of state.appMode === 'gif-kaleido' ? state.kaleidoAssets : []) {
      if (asset.gifData) gifs.add(asset.gifData);
      else srcs.add(asset.src);
    }
    for (const asset of state.appMode === 'rings' ? state.ringsAssets : []) {
      if (asset.gifData) gifs.add(asset.gifData);
      if (asset.src) srcs.add(asset.src);
    }
    for (const asset of state.gifVoronoiAssets) {
      gifs.add(asset.gifData);
      if (asset.src) srcs.add(asset.src);
    }
    this.glitchMotionTextures?.sweep(gifs);
    for (const [gif, arr] of this.gifTextures) {
      if (!gifs.has(gif)) {
        arr.forEach((tx) => tx.destroy(true));
        this.gifTextures.delete(gif);
      }
    }
    for (const [src, tex] of this.staticTextures) {
      if (!srcs.has(src)) {
        tex.destroy(true);
        this.staticTextures.delete(src);
      }
    }
    for (const [original, modes] of this.mirroredTextures) {
      if (original.destroyed) {
        for (const texture of modes.values()) texture.destroy(true);
        this.mirroredTextures.delete(original);
      }
    }
  }
}
