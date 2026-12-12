import {
  Container,
  RendererType,
  RenderTexture,
  Sprite,
  Texture,
  type Renderer,
  type TEXTURE_FORMATS,
  type WebGLRenderer
} from 'pixi.js';
import type { CanvasSize } from '../../../lib/canvasSize';
import type { GifData } from '../../../types';
import { cellSideFor, mandalaRotation, resolveWedgeGeometry } from '../geometry';
import type { KaleidoAsset, KaleidoConfig } from '../model';
import { resolveKaleidoStep } from '../plan';
import { KaleidoSession, MAX_CHECKPOINTS, type KaleidoSessionHooks } from '../timeline';
import { hexToRgb, KaleidoFeedbackPass } from './feedbackPass';

/**
 * Storage for the feedback field. Half floats keep long trails smooth and let
 * dim pixels keep decaying; they need WebGL2's EXT_color_buffer_float. Pixi 8's
 * WebGPU pipelines always target bgra8unorm, so WebGPU (and WebGL without the
 * extension) keeps the default 8-bit field, which the feedback pass
 * dither-quantizes instead.
 */
function fieldFormat(renderer: Renderer): TEXTURE_FORMATS | undefined {
  if (renderer.type !== RendererType.WEBGL) return undefined;
  const gl = renderer as WebGLRenderer;
  return gl.context.webGLVersion === 2 && gl.context.extensions.colorBufferFloat ? 'rgba16float' : undefined;
}

/** One checkpoint: a copy of the cell plus the step it was taken after. */
interface CellCheckpoint {
  step: number;
  texture: RenderTexture;
}

/**
 * PixiJS feedback kaleidoscope renderer — the reference look.
 *
 * Pass 1 runs one simulation step into a square "cell" render target centered
 * on the frame: the step's GIF stamps are drawn unmasked into a stamp layer,
 * then KaleidoFeedbackPass folds every cell pixel into the unit wedge and
 * composites the stamp layer over the previous field (resampled through the
 * step's affine transform with the trail decay) at that folded point for Slice
 * or at the original pixel for Hybrid. The complete field feeds back. Pass 2
 * shows it rotated by the spin.
 *
 * All structural decisions (stamps, transforms, wedge geometry) come from the
 * pure plan, never from shader-side state; only per-pixel feedback
 * accumulation may drift between GPUs. The session replays deterministically
 * and keeps bounded checkpoints so seeking never restarts from scratch
 * (docs/features/kaleidoscope-plan.md).
 */
export class KaleidoGpuRenderer {
  readonly container = new Container();

  private readonly session: KaleidoSession;
  private readonly pass = new KaleidoFeedbackPass('kaleido-feedback');

  /** The cell's output-pixel side; 0 before the first render. */
  private cell = 0;
  /** Texture the next step reads from, and the one it writes to. */
  private read: RenderTexture | null = null;
  private write: RenderTexture | null = null;
  private checkpoints: CellCheckpoint[] = [];

  /** The field as shown: one sprite, rotated by the spin. */
  private readonly display = new Sprite();
  /** Field storage format; undefined is Pixi's 8-bit default. */
  private readonly format: TEXTURE_FORMATS | undefined;

  // This step's stamps, unmasked. Only Slice samples them through the fold.
  private stamps: RenderTexture | null = null;
  private readonly stampRoot = new Container();
  private readonly sprites: Sprite[] = [];
  private readonly copyContainer = new Container();
  private readonly copySprite = new Sprite();
  /** Rendered with `clear: true` to clear a target. */
  private readonly empty = new Container();

  private width = 0;
  private height = 0;
  // Inputs of the frame being rendered; the session hooks run inside render().
  private frameInputs: { config: KaleidoConfig; assets: readonly KaleidoAsset[] } = { config: null!, assets: [] };
  private frameDesign: CanvasSize = { width: 1080, height: 1920 };

  constructor(
    private readonly renderer: Renderer,
    live: boolean,
    private readonly gifTextures: (gif: GifData) => Texture[],
    private readonly staticTexture: (src: string, image?: HTMLImageElement) => Texture | null
  ) {
    this.session = new KaleidoSession(live);
    this.format = fieldFormat(renderer);
    this.display.anchor.set(0.5);
    this.container.addChild(this.display);
  }

  render(
    assets: readonly KaleidoAsset[],
    config: KaleidoConfig,
    t: number,
    width: number,
    height: number,
    design: CanvasSize
  ): void {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const side = cellSideFor(config, w, h, design);
    if (side !== this.cell || this.width !== w || this.height !== h) {
      // The cell pixel grid changed, so the accumulated field is invalid.
      this.ensureSurfaces(side, w, h);
      this.session.reset(Math.max(0, t), this.hooks());
    }
    if (assets !== this.frameInputs.assets) this.session.reset(t, this.hooks());
    this.frameInputs = { config, assets };
    this.frameDesign = design;
    const simT = this.session.advance(t, config, design, this.hooks());
    this.display.texture = this.read ?? Texture.EMPTY;
    this.display.position.set(w / 2, h / 2);
    this.display.rotation = mandalaRotation(config, simT);
    this.container.position.set(-design.width / 2, -design.height / 2);
    this.container.scale.set(design.width / w, design.height / h);
  }

  destroy(): void {
    this.session.reset(0, this.hooks());
    this.releaseSurfaces();
    this.pass.destroy();
    this.stampRoot.destroy({ children: true });
    this.copySprite.destroy();
    this.copyContainer.destroy({ children: true });
    this.empty.destroy();
    this.container.destroy({ children: true });
  }

  // ------------------------------------------------------------- lifecycle

  private hooks(): KaleidoSessionHooks {
    return {
      reset: () => {
        this.clearCell();
        for (const cp of this.checkpoints) cp.texture.destroy(true);
        this.checkpoints = [];
      },
      restoreCheckpoint: targetStep => {
        const candidate = [...this.checkpoints].reverse().find(cp => cp.step <= targetStep);
        if (!candidate || !this.read) return -1;
        this.copyTexture(candidate.texture, this.read);
        return candidate.step;
      },
      step: step => this.stepCell(step),
      checkpoint: step => this.storeCheckpoint(step)
    };
  }

  private ensureSurfaces(side: number, width: number, height: number): void {
    this.releaseSurfaces();
    this.cell = side;
    this.width = width;
    this.height = height;
    this.read = this.createField(side);
    this.write = this.createField(side);
    this.stamps = RenderTexture.create({ width: side, height: side, antialias: false });
    this.clearCell();
  }

  private releaseSurfaces(): void {
    this.display.texture = Texture.EMPTY;
    this.read?.destroy(true);
    this.write?.destroy(true);
    this.stamps?.destroy(true);
    this.read = null;
    this.write = null;
    this.stamps = null;
    for (const cp of this.checkpoints) cp.texture.destroy(true);
    this.checkpoints = [];
    this.cell = 0;
  }

  private createField(side: number): RenderTexture {
    // An explicit `format: undefined` overrides Pixi's default and breaks WebGPU.
    const format = this.format ? { format: this.format } : {};
    return RenderTexture.create({ width: side, height: side, antialias: false, ...format });
  }

  private clearCell(): void {
    if (!this.read || !this.write) return;
    this.renderer.render({ container: this.empty, target: this.read, clear: true });
    this.renderer.render({ container: this.empty, target: this.write, clear: true });
  }

  // ------------------------------------------------------------------ pass 1

  /** Composite one step: stamp the sources, then fold + transform + decay the previous field. */
  private stepCell(step: number): void {
    if (!this.read || !this.write || !this.stamps) return;
    const { config, assets } = this.frameInputs;
    const plan = resolveKaleidoStep(config, assets, step);
    const c = this.cell / 2;
    const px = this.width / this.frameDesign.width;
    const py = this.height / this.frameDesign.height;

    // Batch in plan order. The renderer owns the textures, the pool only
    // borrows them for this pass.
    let count = 0;
    for (const stamp of plan.stamps) {
      const asset = assets[stamp.assetIndex];
      const texture = asset.gifData ? this.gifTextures(asset.gifData)[stamp.frameIndex] : this.staticTexture(asset.src, asset.image);
      if (!texture) continue;
      if (count === this.sprites.length) {
        const sprite = new Sprite();
        sprite.anchor.set(0.5);
        this.sprites.push(this.stampRoot.addChild(sprite));
      }
      const sprite = this.sprites[count++];
      sprite.visible = true;
      sprite.texture = texture;
      sprite.alpha = stamp.alpha;
      sprite.rotation = stamp.rotation;
      const height = stamp.scale * py;
      sprite.scale.set(height * stamp.aspect / texture.width, height / texture.height);
      sprite.position.set(c + stamp.x * px, c + stamp.y * py);
    }
    for (let i = count; i < this.sprites.length; i++) this.sprites[i].visible = false;
    this.renderer.render({ container: this.stampRoot, target: this.stamps, clear: true });
    for (let i = 0; i < count; i++) this.sprites[i].texture = Texture.EMPTY;

    // Inverse of the content transform around the (possibly orbiting) pivot:
    // content' = pivot + R(theta) * zoom * (content - pivot) + offset.
    const cos = Math.cos(plan.feedback.rotation);
    const sin = Math.sin(plan.feedback.rotation);
    const zoom = plan.feedback.zoom;
    const cx = c + plan.feedback.centerX * px;
    const cy = c + plan.feedback.centerY * py;
    const offX = plan.feedback.offsetX * px;
    const offY = plan.feedback.offsetY * py;
    const geometry = resolveWedgeGeometry(config);
    this.pass.run(this.renderer, this.write, this.cell, {
      inv: [
        cos / zoom, sin / zoom, cx - (cos * (cx + offX) + sin * (cy + offY)) / zoom,
        -sin / zoom, cos / zoom, cy - (-sin * (cx + offX) + cos * (cy + offY)) / zoom
      ],
      trail: plan.feedback.trail,
      desaturate: config.trailDesaturate,
      tint: hexToRgb(config.tintColor),
      tintStrength: config.tintStrength,
      segmentAngle: geometry.segmentAngle,
      mirrored: geometry.mirrored,
      hybrid: config.stampSymmetry === 'hybrid',
      step,
      dither: this.format === undefined,
      feedback: this.read,
      stamps: this.stamps
    });

    [this.read, this.write] = [this.write, this.read];
  }

  private storeCheckpoint(step: number): void {
    if (!this.read) return;
    if (this.checkpoints.length >= MAX_CHECKPOINTS) {
      const oldest = this.checkpoints.shift();
      oldest?.texture.destroy(true);
    }
    const copy = this.createField(this.cell);
    this.copyTexture(this.read, copy);
    this.checkpoints.push({ step, texture: copy });
  }

  private copyTexture(from: RenderTexture, to: RenderTexture): void {
    this.copySprite.texture = from;
    this.copyContainer.addChild(this.copySprite);
    this.renderer.render({ container: this.copyContainer, target: to, clear: true });
    this.copyContainer.removeChildren();
    this.copySprite.texture = Texture.EMPTY;
  }
}
