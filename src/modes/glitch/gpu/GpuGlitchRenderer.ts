import { Container, Matrix, RenderTexture, Sprite, Texture, type Renderer } from 'pixi.js';
import type { CanvasSize } from '../../../lib/canvasSize';
import { getGifFrameIndexAtTime } from '../../../lib/gifUtils';
import type { GifData } from '../../../types';
import { packBlockStates, planClock, planGlitchBlocks } from '../blockPlan';
import {
  blockSizePx,
  displacementStrength,
  feedbackRegion,
  LayerBounds,
  layerBounds,
  PixelRect
} from '../layout';
import type { GlitchAsset, GlitchConfig, GlitchLayerSpec } from '../model';
import { getGifMotionField, NO_MOTION, prewarmGlitchMotion } from '../motionField';
import { CHROMA_CELLS, GlitchComposite } from './compositePass';
import { DatamoshStep } from './datamoshStep';
import type { GlitchMotionTextures } from './MotionTextures';
import { createDataTexture } from './regionPass';
import {
  getFrameIndex,
  GlitchTimeline,
  layerLocalTime,
  TimelineHooks,
  TimelineLayer
} from '../timeline';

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
  /** The block composite over the bounds, refreshed with `clean`; the scene shows it. */
  composite: RenderTexture;
  /** Composite scratch: the block look before chroma subsampling, and its chroma grid. */
  look: RenderTexture;
  chroma: RenderTexture;
  /** Packed block states (`packBlockStates`), one texel per block; recreated when the grid changes. */
  state: Texture;
  stateData: Uint8Array;
  stateCols: number;
  stateRows: number;
  /**
   * Change tracking, so the composite reruns only when an input changed. It
   * is a pure function of these inputs, so skipping it leaves the same pixels.
   */
  /** GIF frame texture last drawn into `clean`. */
  cleanFrame: Texture | null | undefined;
  /** Bumped whenever `front` gets new content. */
  feedbackVersion: number;
  /** Inputs of the last composite: `feedbackVersion`, `clean`'s frame, and the packed states. */
  compositedFeedback: number;
  compositedClean: Texture | null | undefined;
  compositedState: Uint8Array;
  node: Container;
  sprite: Sprite;
}

interface GpuLayerResource {
  /** Null when the layer lies entirely outside the output. */
  surfaces: LayerSurfaces | null;
}

type GpuLayer = TimelineLayer<GpuLayerResource>;

/**
 * Settled layers kept animating before the oldest bake into a still image.
 * Settled layers draw as plain sprites, about 0.1 ms of GPU each at
 * 1080×1920 on an Apple M-series chip (plan phase 7).
 */
const GPU_MAX_ACTIVE_LAYERS = 40;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 8 bits per channel; Pixi's default unorm format (bgra8 on WebGPU), never a float target. */
function createTarget(width: number, height: number): RenderTexture {
  return RenderTexture.create({ width, height, scaleMode: 'nearest', antialias: false });
}

/**
 * PixiJS GIF Glitch renderer: the GPU-first path and the default look on GPU
 * backends (CpuGlitchRenderer is the lite fallback). Schedule, layout, and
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
  private readonly datamosh = new DatamoshStep();
  private readonly composite = new GlitchComposite();
  private readonly passTransform = new Matrix();

  private width = 0;
  private height = 0;
  // Config and design for the frame being rendered; hooks run inside render().
  private config!: GlitchConfig;
  private design!: CanvasSize;

  constructor(
    private readonly renderer: Renderer,
    live: boolean,
    private readonly gifTextures: (gif: GifData) => Texture[],
    private readonly motionTextures: GlitchMotionTextures
  ) {
    this.timeline = new GlitchTimeline<GpuLayerResource>(live, GPU_MAX_ACTIVE_LAYERS);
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
    this.datamosh.destroy();
    this.composite.destroy();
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
    const composite = createTarget(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
    const look = createTarget(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
    const chroma = createTarget(CHROMA_CELLS, CHROMA_CELLS);
    const stateData = new Uint8Array(4);
    const state = createDataTexture(stateData, 1, 1);
    const sprite = new Sprite(composite);
    sprite.position.set(bounds.x0, bounds.y0);
    // Its own render group, so the composite never batches with GIF frames.
    // Pixi caches a bind group per batched texture set and tears each one
    // down when a member texture is destroyed; batching layer textures with
    // the ever-changing GIF frames made releasing a layer cost tens of ms.
    const node = new Container({ isRenderGroup: true });
    node.addChild(sprite);

    // The new layer is not in the timeline yet, so the scene laid out at
    // stepTime is exactly what it lands on. GPU to GPU, region only.
    this.layoutScene(stepTime);
    this.passTransform.identity().translate(-region.x, -region.y);
    this.renderer.render({ container: this.scene, target: front, clear: true, transform: this.passTransform });

    return {
      bounds, region, front, back, clean, composite, look, chroma, state, stateData, stateCols: 1, stateRows: 1,
      cleanFrame: undefined, feedbackVersion: 0, compositedFeedback: -1, compositedClean: undefined, compositedState: new Uint8Array(0),
      node, sprite
    };
  }

  private releaseSurfaces(s: LayerSurfaces | null): void {
    if (!s) return;
    s.node.removeFromParent();
    s.node.destroy({ children: true });
    s.front.destroy(true);
    s.back.destroy(true);
    s.clean.destroy(true);
    s.composite.destroy(true);
    s.look.destroy(true);
    s.chroma.destroy(true);
    s.state.destroy(true);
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
   * One simulation step of a layer's feedback. On a GIF frame change (the
   * P-frame), the datamosh shader warps `front` by the incoming motion and
   * adds the motion-compensated residual into `back`, then they swap. Decay
   * toward the incoming frame then blends over the result on every step.
   */
  private stepFeedback(layer: GpuLayer, stepTime: number, frameIdx: number, frameChanged: boolean): void {
    const s = layer.resource?.surfaces;
    if (!s) return;

    const strength = displacementStrength(this.config);
    const residualGain = this.config.residualGain;
    if (frameChanged && (strength > 0 || residualGain > 0)) {
      const gif = layer.spec.asset.gifData;
      const field = getGifMotionField(gif);
      const hasMotion = field !== null && field.frameCount > frameIdx;
      const frames = this.gifTextures(gif);
      const n = frames.length;
      this.datamosh.run(this.renderer, s.back, {
        region: s.region,
        bounds: s.bounds,
        feedback: s.front,
        motion: hasMotion ? this.motionTextures.get(gif, field, frameIdx) : this.motionTextures.zero,
        motionCols: hasMotion ? field.cols : NO_MOTION.cols,
        motionRows: hasMotion ? field.rows : NO_MOTION.rows,
        strength,
        // Frame f's motion is measured from frame f - 1 (wrapping), so the
        // residual pairs it with that frame even when playback skips frames.
        cur: frames[frameIdx] ?? null,
        prev: n > 1 ? frames[(frameIdx - 1 + n) % n] ?? null : null,
        residualGain
      });
      [s.front, s.back] = [s.back, s.front];
      s.feedbackVersion++;
    }

    // A separate pass, so the decay frame never shares a batch (and a cached
    // bind group) with the feedback texture.
    if (this.config.feedbackDecay > 0) {
      this.renderFrameInto(s.front, layer.spec, stepTime, s.region.x, s.region.y, false, this.config.feedbackDecay * 0.18);
      s.feedbackVersion++;
    }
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
   * Block composite of a glitching layer: the shared block plan, packed into
   * the layer's state texture, drives the composite shader over its bounds.
   */
  private layoutGlitching(layer: GpuLayer, s: LayerSurfaces, simT: number): void {
    const spec = layer.spec;
    const b = s.bounds;
    // GIFs change frame far less often than the display refreshes.
    const cleanFrame = this.frameTexture(spec, simT);
    if (cleanFrame !== s.cleanFrame) {
      this.renderFrameInto(s.clean, spec, simT, b.x0, b.y0, true);
      s.cleanFrame = cleanFrame;
    }

    const blockPx = blockSizePx(this.config, this.width, this.design);
    // Pending analysis reads as no motion; the field is picked up as soon as it lands.
    const plan = planGlitchBlocks({
      bounds: b,
      blockPx,
      width: this.width,
      config: this.config,
      seed: spec.seed,
      ...planClock(spec, simT, this.config),
      field: getGifMotionField(spec.asset.gifData) ?? NO_MOTION,
      frameIdx: getFrameIndex(spec.asset.gifData, layerLocalTime(spec, simT, this.config))
    });
    if (plan.cols !== s.stateCols || plan.rows !== s.stateRows) {
      // Safe to destroy: the composite passes bind these only while they run.
      s.state.destroy(true);
      s.stateData = new Uint8Array(plan.cols * plan.rows * 4);
      s.state = createDataTexture(s.stateData, plan.cols, plan.rows);
      s.chroma.destroy(true);
      s.chroma = createTarget(plan.cols * CHROMA_CELLS, plan.rows * CHROMA_CELLS);
      s.stateCols = plan.cols;
      s.stateRows = plan.rows;
    }
    packBlockStates(plan, s.stateData);
    // Feedback changes at most once per simulation step and block decisions
    // once per tick or recovery, so many display frames can reuse the last
    // composite.
    if (s.compositedFeedback === s.feedbackVersion && s.compositedClean === s.cleanFrame && sameBytes(s.compositedState, s.stateData)) return;
    s.compositedFeedback = s.feedbackVersion;
    s.compositedClean = s.cleanFrame;
    if (s.compositedState.length !== s.stateData.length) s.compositedState = new Uint8Array(s.stateData.length);
    s.compositedState.set(s.stateData);
    s.state.source.update();

    this.composite.run(this.renderer, s.composite, {
      bounds: b,
      region: s.region,
      blockPx,
      state: s.state,
      feedback: s.front,
      clean: s.clean,
      look: s.look,
      chroma: s.chroma
    });
  }
}
