import { Container, Graphics, RenderTexture, Sprite, Texture, type Renderer } from 'pixi.js';
import type { CanvasSize } from '../../../lib/canvasSize';
import { getGifFrameIndexAtTime } from '../../../lib/gifUtils';
import type { GifData } from '../../../types';
import { applySpiral, cellSideFor, resolveWedgeGeometry, segmentRotation } from '../geometry';
import type { KaleidoAsset, KaleidoConfig } from '../model';
import { resolveKaleidoStep } from '../plan';
import { KaleidoSession, MAX_CHECKPOINTS, type KaleidoSessionHooks } from '../timeline';
import { hexToRgb, KaleidoFeedbackPass } from './feedbackPass';

/** One checkpoint: a copy of the cell plus the step it was taken after. */
interface CellCheckpoint {
  step: number;
  texture: RenderTexture;
}

/**
 * PixiJS feedback kaleidoscope renderer — the reference look.
 *
 * Pass 1 runs one simulation step into a square "cell" render target centered
 * on the frame: the previous cell is resampled through the step's affine
 * transform with the trail decay (KaleidoFeedbackPass), then the step's GIF
 * stamps are drawn on top, masked to the unit wedge. Pass 2 instances the
 * cell N-fold with mirror and rotation onto the frame.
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

  /** Full-frame instanced copies of the cell. */
  private readonly instances: { segment: number; mirrored: boolean; sprite: Sprite }[] = [];
  private readonly instanceRoot = new Container();
  private instanceKey = '';

  // Offscreen stamp pass: the masked content plus its sector mask as a
  // sibling, so Pixi keeps the mask transform up to date (same pattern as the
  // GIF Voronoi cells).
  private readonly stampWrapper = new Container();
  private readonly stampContent = new Container();
  private readonly sectorMask = new Graphics();
  private stampKey = '';
  private readonly stampSprite = new Sprite();
  private readonly copyContainer = new Container();
  private readonly copySprite = new Sprite();

  private width = 0;
  private height = 0;
  // Inputs of the frame being rendered; the session hooks run inside render().
  private frameInputs: { config: KaleidoConfig; assets: readonly KaleidoAsset[] } = { config: null!, assets: [] };
  private frameDesign: CanvasSize = { width: 1080, height: 1920 };

  constructor(
    private readonly renderer: Renderer,
    live: boolean,
    private readonly gifTextures: (gif: GifData) => Texture[],
    private readonly staticTexture: (src: string) => Texture | null
  ) {
    this.session = new KaleidoSession(live);
    this.stampContent.mask = this.sectorMask;
    this.stampWrapper.addChild(this.stampContent, this.sectorMask);
    this.container.addChild(this.instanceRoot);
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
    this.frameInputs = { config, assets };
    this.frameDesign = design;
    const simT = this.session.advance(t, config, design, this.hooks());
    this.layoutInstances(config, simT, w, h);
    this.container.position.set(-design.width / 2, -design.height / 2);
    this.container.scale.set(design.width / w, design.height / h);
  }

  destroy(): void {
    this.session.reset(0, this.hooks());
    this.releaseSurfaces();
    this.pass.destroy();
    for (const instance of this.instances) instance.sprite.destroy();
    this.instances.length = 0;
    this.stampSprite.destroy();
    this.copySprite.destroy();
    this.sectorMask.destroy();
    this.stampContent.destroy();
    this.stampWrapper.destroy();
    this.copyContainer.destroy();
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
      step: (step, time) => this.stepCell(step, time),
      checkpoint: step => this.storeCheckpoint(step)
    };
  }

  private ensureSurfaces(side: number, width: number, height: number): void {
    this.releaseSurfaces();
    this.cell = side;
    this.width = width;
    this.height = height;
    this.read = RenderTexture.create({ width: side, height: side, antialias: false });
    this.write = RenderTexture.create({ width: side, height: side, antialias: false });
    this.clearCell();
    this.stampKey = ''; // rebuild the sector mask for the new cell size
  }

  private releaseSurfaces(): void {
    this.read?.destroy(true);
    this.write?.destroy(true);
    this.read = null;
    this.write = null;
    for (const cp of this.checkpoints) cp.texture.destroy(true);
    this.checkpoints = [];
    this.cell = 0;
  }

  private clearCell(): void {
    if (!this.read || !this.write) return;
    this.renderer.render({ container: new Container(), target: this.read, clear: true });
    this.renderer.render({ container: new Container(), target: this.write, clear: true });
  }

  // ------------------------------------------------------------------ pass 1

  /** Composite one step: transform + decay the previous cell, stamp the sources. */
  private stepCell(step: number, time: number): void {
    if (!this.read || !this.write) return;
    const { config, assets } = this.frameInputs;
    const plan = resolveKaleidoStep(config, assets.length, step);
    const c = this.cell / 2;

    // Inverse of the content transform around the cell centre:
    // content' = centre + R(theta) * zoom * (content - centre) + offset.
    const cos = Math.cos(plan.feedback.rotation);
    const sin = Math.sin(plan.feedback.rotation);
    const zoom = plan.feedback.zoom;
    const px = this.width / this.frameDesign.width;
    const py = this.height / this.frameDesign.height;
    const offX = plan.feedback.offsetX * px;
    const offY = plan.feedback.offsetY * py;
    this.pass.run(this.renderer, this.write, this.cell, {
      inv: [
        cos / zoom, sin / zoom, c - (cos * (c + offX) + sin * (c + offY)) / zoom,
        -sin / zoom, cos / zoom, c - (-sin * (c + offX) + cos * (c + offY)) / zoom
      ],
      trail: plan.feedback.trail,
      desaturate: config.trailDesaturate,
      tint: hexToRgb(config.tintColor),
      tintStrength: config.tintStrength,
      feedback: this.read
    });

    // New stamps on top, masked to the unit wedge. The pass cleared the
    // target, so these composite over the transformed field.
    this.stampContent.removeChildren();
    this.syncStampMask(config);
    for (const stamp of plan.stamps) {
      const asset = assets[stamp.assetIndex];
      if (!asset) continue;
      const texture = this.textureFor(asset, config, time, stamp.phase);
      if (!texture) continue;
      const spiraled = applySpiral(config, stamp.x, stamp.y);
      this.stampSprite.texture = texture;
      this.stampSprite.anchor.set(0.5);
      this.stampSprite.alpha = stamp.alpha;
      this.stampSprite.rotation = stamp.rotation;
      // Stamp `scale` is its design-space height; keep the source's aspect.
      const aspect = texture.width / Math.max(1, texture.height);
      const heightPx = stamp.scale * py;
      this.stampSprite.scale.set(heightPx * aspect / texture.width, heightPx / texture.height);
      this.stampSprite.position.set(c + spiraled.x * px, c + spiraled.y * py);
      this.stampContent.addChild(this.stampSprite);
      this.renderer.render({ container: this.stampWrapper, target: this.write, clear: false });
    }

    [this.read, this.write] = [this.write, this.read];
  }

  private textureFor(asset: KaleidoAsset, config: KaleidoConfig, time: number, phase: number): Texture | null {
    if (asset.gifData) {
      const sourceTime = time * config.gifSpeed + phase * asset.gifData.totalDurationMs / 1000;
      const idx = getGifFrameIndexAtTime(asset.gifData, sourceTime, 1);
      return idx < 0 ? null : this.gifTextures(asset.gifData)[idx] ?? null;
    }
    return this.staticTexture(asset.src);
  }

  /** Sector clip for the stamp pass, in cell pixels around the centre. */
  private syncStampMask(config: KaleidoConfig): void {
    const geometry = resolveWedgeGeometry(config);
    const key = `${geometry.cellAngle}|${this.cell}`;
    if (key === this.stampKey) return;
    this.stampKey = key;
    const c = this.cell / 2;
    // Half a pixel of angular bleed on each edge hides seams between the
    // instanced copies without visibly widening the wedge.
    const pad = 1.5 / c;
    const g = this.sectorMask;
    g.clear();
    g.moveTo(c, c);
    g.arc(c, c, c, -geometry.cellAngle / 2 - pad, geometry.cellAngle / 2 + pad);
    g.closePath();
    g.fill({ color: 0xffffff });
  }

  private storeCheckpoint(step: number): void {
    if (!this.read) return;
    if (this.checkpoints.length >= MAX_CHECKPOINTS) {
      const oldest = this.checkpoints.shift();
      oldest?.texture.destroy(true);
    }
    const copy = RenderTexture.create({ width: this.cell, height: this.cell, antialias: false });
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

  // ------------------------------------------------------------------ pass 2

  /** Instance the cell into every segment, plus mirrored copies when enabled. */
  private layoutInstances(config: KaleidoConfig, simT: number, width: number, height: number): void {
    const geometry = resolveWedgeGeometry(config);
    const segments = Math.max(2, Math.round(config.segments));
    const key = `${segments}|${geometry.mirrored}`;
    if (key !== this.instanceKey) {
      this.instanceKey = key;
      for (const instance of this.instances) instance.sprite.destroy();
      this.instances.length = 0;
      for (let i = 0; i < segments; i++) {
        const sprite = new Sprite();
        sprite.anchor.set(0.5);
        this.instances.push({ segment: i, mirrored: false, sprite });
        this.instanceRoot.addChild(sprite);
        if (geometry.mirrored) {
          const flipped = new Sprite();
          flipped.anchor.set(0.5);
          // Mirror across the segment's bisector: flip the cell's y axis,
          // then rotate exactly like the plain copy.
          flipped.scale.set(1, -1);
          this.instances.push({ segment: i, mirrored: true, sprite: flipped });
          this.instanceRoot.addChild(flipped);
        }
      }
    }
    for (const instance of this.instances) {
      instance.sprite.texture = this.read;
      instance.sprite.position.set(width / 2, height / 2);
      instance.sprite.rotation = segmentRotation(geometry, config, instance.segment, simT);
    }
  }
}
