import { Container, Matrix, MeshSimple, RenderTexture, Sprite, Texture, type Renderer } from 'pixi.js';
import type { CanvasSize } from '../../../lib/canvasSize';
import { getGifFrameIndexAtTime } from '../../../lib/gifUtils';
import type { GifData } from '../../../types';
import { blockRecoveryThreshold } from '../blocks';
import {
  blockShiftSource,
  blockSizePx,
  displacementStrength,
  feedbackRegion,
  LayerBounds,
  layerBounds,
  motionCellAt,
  PixelRect
} from '../layout';
import type { GlitchAsset, GlitchConfig, GlitchLayerSpec } from '../model';
import { getGifMotionField, NO_MOTION, prewarmGlitchMotion } from '../motionField';
import {
  getFrameIndex,
  GlitchTimeline,
  glitchProgress,
  layerLocalTime,
  TimelineHooks,
  TimelineLayer
} from '../timeline';

/**
 * Textured axis-aligned quads in one mesh, for block copies between render
 * textures. Unused capacity collapses to zero-area quads, so the buffers
 * only grow.
 */
class QuadBatch {
  readonly mesh: MeshSimple;
  private capacity = 0;
  private count = 0;
  private positions = new Float32Array(0);
  private uvs = new Float32Array(0);

  constructor(texture: Texture) {
    this.mesh = new MeshSimple({
      texture,
      vertices: new Float32Array(8),
      uvs: new Float32Array(8),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3])
    });
    // Large meshes otherwise draw through Pixi's single shared mesh shader,
    // whose bind group dies with the last render texture it sampled and then
    // breaks every later mesh draw. The batcher binds textures per batch.
    this.mesh.geometry.batchMode = 'batch';
    this.reserve(1);
  }

  /** Start a batch sampling `texture`, whose pixel size maps UVs. */
  begin(texture: Texture, quads: number): void {
    if (this.mesh.texture !== texture) this.mesh.texture = texture;
    this.reserve(quads);
    this.count = 0;
  }

  /** Copy a `w`×`h` texel rect at (sx, sy) in the texture to (x, y). */
  push(x: number, y: number, w: number, h: number, sx: number, sy: number): void {
    const tw = this.mesh.texture.width;
    const th = this.mesh.texture.height;
    const i = this.count * 8;
    const p = this.positions;
    const t = this.uvs;
    p[i] = x; p[i + 1] = y;
    p[i + 2] = x + w; p[i + 3] = y;
    p[i + 4] = x + w; p[i + 5] = y + h;
    p[i + 6] = x; p[i + 7] = y + h;
    const u0 = sx / tw;
    const v0 = sy / th;
    const u1 = (sx + w) / tw;
    const v1 = (sy + h) / th;
    t[i] = u0; t[i + 1] = v0;
    t[i + 2] = u1; t[i + 3] = v0;
    t[i + 4] = u1; t[i + 5] = v1;
    t[i + 6] = u0; t[i + 7] = v1;
    this.count++;
  }

  end(): void {
    this.positions.fill(0, this.count * 8);
    this.uvs.fill(0, this.count * 8);
    this.mesh.geometry.getBuffer('aPosition').update();
    this.mesh.geometry.getBuffer('aUV').update();
  }

  destroy(): void {
    const geometry = this.mesh.geometry;
    this.mesh.destroy();
    geometry.destroy();
  }

  private reserve(quads: number): void {
    if (quads <= this.capacity) return;
    const capacity = Math.max(quads, Math.ceil(this.capacity * 1.5));
    this.positions = new Float32Array(capacity * 8);
    this.uvs = new Float32Array(capacity * 8);
    const indices = new Uint32Array(capacity * 6);
    for (let q = 0; q < capacity; q++) {
      const v = q * 4;
      indices.set([v, v + 1, v + 2, v, v + 2, v + 3], q * 6);
    }
    const geometry = this.mesh.geometry;
    geometry.positions = this.positions;
    geometry.uvs = this.uvs;
    geometry.indices = indices;
    this.capacity = capacity;
  }
}

/** GPU state of a glitching layer whose bounds fall inside the output. */
interface LayerSurfaces {
  bounds: LayerBounds;
  /** Output-pixel rect the feedback textures cover: the bounds plus shift padding. */
  region: PixelRect;
  /** Current feedback (the frozen scene being dragged around); swapped with `back` each step. */
  front: RenderTexture;
  back: RenderTexture;
  /** The incoming GIF frame over the layer's bounds, refreshed whenever the scene is laid out. */
  clean: RenderTexture;
  node: Container;
  glitched: QuadBatch;
  recovered: QuadBatch;
}

interface GpuLayerResource {
  /** Null when the layer lies entirely outside the output. */
  surfaces: LayerSurfaces | null;
}

type GpuLayer = TimelineLayer<GpuLayerResource>;

/** 8 bits per channel; Pixi's default unorm format (bgra8 on WebGPU), never a float target. */
function createTarget(width: number, height: number): RenderTexture {
  return RenderTexture.create({ width, height, scaleMode: 'nearest', antialias: false });
}

/**
 * PixiJS GIF Glitch renderer: the GPU-first path, opt-in behind `?glitch=gpu`
 * while it reaches parity with the Canvas 2D look. Schedule, layout, and
 * block decisions come from the same shared code as CpuGlitchRenderer; this
 * class only moves pixels, and only between GPU textures.
 *
 * Feedback lives in a pair of render textures per glitching layer, sized to
 * the layer's bounds plus the largest one-step block shift. Everything is in
 * output pixels; `container` maps that onto the design frame.
 */
export class GpuGlitchRenderer {
  readonly container = new Container();

  private readonly timeline: GlitchTimeline<GpuLayerResource>;
  private readonly hooks: TimelineHooks<GpuLayerResource>;
  /** Output-pixel scene: baked image, then each active layer. Rendered on stage and into spawn captures. */
  private readonly scene = new Container();
  private readonly bakedSprite = new Sprite();
  private baked: RenderTexture | null = null;
  private readonly settledSprites = new Map<GpuLayer, Sprite>();

  // Scratch display objects for offscreen passes; detached between uses.
  private readonly passRoot = new Container();
  private readonly frameSprite = new Sprite();
  private readonly copyBatch = new QuadBatch(Texture.EMPTY);
  private readonly passTransform = new Matrix();

  private width = 0;
  private height = 0;
  // Config and design for the frame being rendered; hooks run inside render().
  private config!: GlitchConfig;
  private design!: CanvasSize;

  constructor(
    private readonly renderer: Renderer,
    live: boolean,
    private readonly gifTextures: (gif: GifData) => Texture[]
  ) {
    this.timeline = new GlitchTimeline<GpuLayerResource>(live);
    this.hooks = {
      reset: () => this.clearTarget(this.baked),
      spawn: (layer, stepTime) => ({ surfaces: this.spawnSurfaces(layer.spec, stepTime) }),
      step: (layer, stepTime, frameIdx, frameChanged) => this.stepFeedback(layer, stepTime, frameIdx, frameChanged),
      release: layer => this.releaseSurfaces(layer.resource?.surfaces ?? null),
      bake: (layer, stepTime) => this.bakeLayer(layer.spec, stepTime)
    };
    this.bakedSprite.label = 'glitch-baked';
    this.scene.addChild(this.bakedSprite);
    this.container.addChild(this.scene);
    this.frameSprite.anchor.set(0.5);
  }

  render(
    assets: readonly GlitchAsset[],
    config: GlitchConfig,
    t: number,
    width: number,
    height: number,
    design: CanvasSize
  ): void {
    this.config = config;
    this.design = design;
    this.ensureSize(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), t);
    prewarmGlitchMotion(assets);
    const simT = this.timeline.advance(t, assets, config, design, this.hooks);
    this.layoutScene(simT);
    this.container.position.set(-design.width / 2, -design.height / 2);
    this.container.scale.set(design.width / this.width, design.height / this.height);
  }

  destroy(): void {
    // Hooks need a config only for steps and spawns, which a reset never runs.
    this.timeline.reset(0, this.hooks);
    this.destroySettledSprites(new Set());
    this.bakedSprite.texture = Texture.EMPTY;
    this.baked?.destroy(true);
    this.baked = null;
    this.copyBatch.destroy();
    this.frameSprite.destroy();
    this.passRoot.destroy();
    this.container.destroy({ children: true });
    this.width = 0;
    this.height = 0;
  }

  // ------------------------------------------------------------- lifecycle

  private ensureSize(width: number, height: number, t: number): void {
    if (this.width === width && this.height === height && this.baked) return;
    this.width = width;
    this.height = height;
    this.bakedSprite.texture = Texture.EMPTY;
    this.baked?.destroy(true);
    this.baked = createTarget(width, height);
    this.bakedSprite.texture = this.baked;
    // Feedback is in output pixels, so a resize restarts the collage; the
    // reset releases every layer's render textures and clears the bake.
    this.timeline.reset(t, this.hooks);
    this.destroySettledSprites(new Set());
  }

  private spawnSurfaces(spec: GlitchLayerSpec, stepTime: number): LayerSurfaces | null {
    const bounds = layerBounds(spec, this.width, this.height, this.design);
    if (!bounds) return null;
    const region = feedbackRegion(bounds, displacementStrength(this.config), this.width, this.height);
    const front = createTarget(region.width, region.height);
    const back = createTarget(region.width, region.height);
    const clean = createTarget(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
    const glitched = new QuadBatch(front);
    const recovered = new QuadBatch(clean);
    // Its own render group, so feedback textures only ever batch with each
    // other. Pixi caches a bind group per batched texture set and tears each
    // one down when a member texture is destroyed; batching feedback with the
    // ever-changing GIF frames made releasing a layer cost tens of ms.
    const node = new Container({ isRenderGroup: true });
    node.addChild(glitched.mesh, recovered.mesh);

    // The new layer is not in the timeline yet, so the scene laid out at
    // stepTime is exactly what it lands on. GPU to GPU, region only.
    this.layoutScene(stepTime);
    this.passTransform.identity().translate(-region.x, -region.y);
    this.renderer.render({ container: this.scene, target: front, clear: true, transform: this.passTransform });

    return { bounds, region, front, back, clean, node, glitched, recovered };
  }

  private releaseSurfaces(s: LayerSurfaces | null): void {
    if (!s) return;
    s.node.removeFromParent();
    s.glitched.destroy();
    s.recovered.destroy();
    s.node.destroy();
    s.front.destroy(true);
    s.back.destroy(true);
    s.clean.destroy(true);
  }

  private destroySettledSprites(keep: Set<GpuLayer>): void {
    for (const [layer, sprite] of this.settledSprites) {
      if (keep.has(layer)) continue;
      sprite.destroy();
      this.settledSprites.delete(layer);
    }
  }

  // ---------------------------------------------------------------- passes

  private clearTarget(target: RenderTexture | null): void {
    if (!target) return;
    this.renderer.render({ container: this.passRoot, target, clear: true });
  }

  /** GIF frame texture of a layer at simulation time `simT`, or null before its frames exist. */
  private frameTexture(spec: GlitchLayerSpec, simT: number): Texture | null {
    const idx = getGifFrameIndexAtTime(spec.asset.gifData, layerLocalTime(spec, simT, this.config), 1);
    return idx < 0 ? null : this.gifTextures(spec.asset.gifData)[idx] ?? null;
  }

  /** Place `sprite` as the layer's GIF frame in output pixels. */
  private placeFrame(sprite: Sprite, spec: GlitchLayerSpec, texture: Texture): void {
    const sx = this.width / this.design.width;
    const sy = this.height / this.design.height;
    sprite.texture = texture;
    sprite.anchor.set(0.5);
    sprite.position.set((this.design.width / 2 + spec.x) * sx, (this.design.height / 2 + spec.y) * sy);
    sprite.rotation = spec.rotation;
    sprite.scale.set(spec.width * sx / texture.width, spec.height * sy / texture.height);
  }

  /** Draw one GIF frame into `target`, shifted by (-ox, -oy). */
  private renderFrameInto(target: RenderTexture, spec: GlitchLayerSpec, simT: number, ox: number, oy: number, clear: boolean, alpha = 1): void {
    const texture = this.frameTexture(spec, simT);
    if (!texture) {
      if (clear) this.clearTarget(target);
      return;
    }
    this.placeFrame(this.frameSprite, spec, texture);
    this.frameSprite.alpha = alpha;
    this.passRoot.addChild(this.frameSprite);
    this.passTransform.identity().translate(-ox, -oy);
    this.renderer.render({ container: this.passRoot, target, clear, transform: this.passTransform });
    this.passRoot.removeChildren();
    this.frameSprite.texture = Texture.EMPTY;
  }

  private bakeLayer(spec: GlitchLayerSpec, stepTime: number): void {
    if (this.baked) this.renderFrameInto(this.baked, spec, stepTime, 0, 0, false);
  }

  /**
   * One simulation step of a layer's feedback: the CPU renderer's whole-block
   * shifts, then the decay blend toward the incoming frame. Reads `front`,
   * writes `back`, then swaps.
   */
  private stepFeedback(layer: GpuLayer, stepTime: number, frameIdx: number, frameChanged: boolean): void {
    const s = layer.resource?.surfaces;
    if (!s) return;

    const displace = frameChanged && this.config.motionDisplacement > 0;
    const decay = this.config.feedbackDecay > 0;
    if (!displace && !decay) return;

    const { bounds: b, region } = s;
    const mf = displace ? getGifMotionField(layer.spec.asset.gifData) ?? NO_MOTION : NO_MOTION;
    const strength = displacementStrength(this.config);
    const blockPx = blockSizePx(this.config, this.width, this.design);
    const cols = Math.max(1, Math.ceil((b.x1 - b.x0) / blockPx));
    const rows = Math.max(1, Math.ceil((b.y1 - b.y0) / blockPx));

    // `back` is cleared and every pixel is written exactly once (four strips
    // around the bounds, then each block from its source), so source-over
    // reproduces `front` bit-exactly wherever nothing moved.
    const batch = this.copyBatch;
    batch.begin(s.front, cols * rows + 4);
    const local = (x: number, y: number, w: number, h: number, sx: number, sy: number) => {
      if (w > 0 && h > 0) batch.push(x - region.x, y - region.y, w, h, sx - region.x, sy - region.y);
    };
    const rx1 = region.x + region.width;
    const ry1 = region.y + region.height;
    local(region.x, region.y, region.width, b.y0 - region.y, region.x, region.y);
    local(region.x, b.y1, region.width, ry1 - b.y1, region.x, b.y1);
    local(region.x, b.y0, b.x0 - region.x, b.y1 - b.y0, region.x, b.y0);
    local(b.x1, b.y0, rx1 - b.x1, b.y1 - b.y0, b.x1, b.y0);

    for (let br = 0; br < rows; br++) {
      const py = b.y0 + br * blockPx;
      const bh = Math.min(blockPx, b.y1 - py);
      for (let bc = 0; bc < cols; bc++) {
        const px = b.x0 + bc * blockPx;
        const bw = Math.min(blockPx, b.x1 - px);
        const src = displace ? blockShiftSource(b, mf, frameIdx, strength, px, py, bw, bh, region) : null;
        local(px, py, bw, bh, src ? src.x : px, src ? src.y : py);
      }
    }
    batch.end();

    this.passRoot.addChild(batch.mesh);
    this.renderer.render({ container: this.passRoot, target: s.back, clear: true });
    this.passRoot.removeChildren();
    batch.mesh.texture = Texture.EMPTY;

    // A separate pass rather than a second child, so the decay frame never
    // shares a batch (and a cached bind group) with the feedback texture.
    if (decay) this.renderFrameInto(s.back, layer.spec, stepTime, region.x, region.y, false, this.config.feedbackDecay * 0.18);

    [s.front, s.back] = [s.back, s.front];
  }

  // ----------------------------------------------------------------- scene

  /** Bring the scene's display list to simulation time `simT` for the timeline's current layers. */
  private layoutScene(simT: number): void {
    const children: Container[] = [this.bakedSprite];
    const present = new Set<GpuLayer>();

    for (const layer of this.timeline.layers) {
      present.add(layer);
      const surfaces = layer.resource?.surfaces;
      if (layer.resource) {
        if (surfaces) {
          this.layoutGlitching(layer, surfaces, simT);
          children.push(surfaces.node);
        }
        continue;
      }
      const texture = this.frameTexture(layer.spec, simT);
      if (!texture) continue;
      let sprite = this.settledSprites.get(layer);
      if (!sprite) {
        sprite = new Sprite();
        this.settledSprites.set(layer, sprite);
      }
      this.placeFrame(sprite, layer.spec, texture);
      children.push(sprite);
    }
    this.destroySettledSprites(present);

    const current = this.scene.children;
    if (current.length !== children.length || children.some((child, i) => current[i] !== child)) {
      this.scene.removeChildren();
      this.scene.addChild(...children);
    }
  }

  /**
   * Block composite of a glitching layer: recovered blocks show the clean
   * incoming frame, the rest show feedback. Recovery uses the CPU renderer's
   * thresholds; per-block corruption artifacts arrive with the GPU composite
   * shader (plan phase 5).
   */
  private layoutGlitching(layer: GpuLayer, s: LayerSurfaces, simT: number): void {
    const spec = layer.spec;
    const b = s.bounds;
    this.renderFrameInto(s.clean, spec, simT, b.x0, b.y0, true);

    const progress = glitchProgress(spec, simT, this.config);
    const blockPx = blockSizePx(this.config, this.width, this.design);
    const cols = Math.max(1, Math.ceil((b.x1 - b.x0) / blockPx));
    const rows = Math.max(1, Math.ceil((b.y1 - b.y0) / blockPx));
    const mf = getGifMotionField(spec.asset.gifData) ?? NO_MOTION;
    const mfOffset = getFrameIndex(spec.asset.gifData, layerLocalTime(spec, simT, this.config)) * mf.cols * mf.rows;

    s.glitched.begin(s.front, cols * rows);
    s.recovered.begin(s.clean, cols * rows);
    for (let br = 0; br < rows; br++) {
      const py = b.y0 + br * blockPx;
      const bh = Math.min(blockPx, b.y1 - py);
      for (let bc = 0; bc < cols; bc++) {
        const px = b.x0 + bc * blockPx;
        const bw = Math.min(blockPx, b.x1 - px);
        const cell = motionCellAt(b, mf.cols, mf.rows, px + bw / 2, py + bh / 2);
        // Blocks centred outside the rotated GIF only carry its edge; keep them clean.
        const mag = cell < 0 ? 0 : mf.magnitudes[mfOffset + cell] ?? 0;
        const recovered = cell < 0
          || progress >= blockRecoveryThreshold(this.config.recoveryPattern, bc, br, cols, rows, spec.seed, mag);
        if (recovered) s.recovered.push(px, py, bw, bh, px - b.x0, py - b.y0);
        else s.glitched.push(px, py, bw, bh, px - s.region.x, py - s.region.y);
      }
    }
    s.glitched.end();
    s.recovered.end();
  }
}
