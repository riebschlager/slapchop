import { DESIGN_SHORT_SIDE, REFERENCE_HALF_HEIGHT, type CanvasSize } from '../../lib/canvasSize';
import type { KaleidoConfig } from './model';

/**
 * Wedge geometry of the mandala, shared by every renderer so both instance
 * the same sectors. The rendered unit cell is the sector between
 * `-cellAngle / 2` and `+cellAngle / 2` (bisector on the +x axis, center
 * origin); segments rotate copies of it around the center. With `mirror`,
 * each segment also draws the cell mirrored across its bisector, doubling
 * the visible wedge count to `2 * segments`.
 */
export interface KaleidoWedgeGeometry {
  /** Radians from one segment to the next. */
  segmentAngle: number;
  /** Radians covered by one rendered unit cell. */
  cellAngle: number;
  mirrored: boolean;
}

export function resolveWedgeGeometry(config: KaleidoConfig): KaleidoWedgeGeometry {
  const segmentAngle = (Math.PI * 2) / Math.max(2, Math.round(config.segments));
  return { segmentAngle, cellAngle: config.mirror ? segmentAngle / 2 : segmentAngle, mirrored: config.mirror };
}

/**
 * Fold an angle (radians, around the center) into the unit cell, so every
 * point of the field reads from the one wedge the feedback is computed in.
 * Without mirroring, segments are plain rotated copies; with mirroring, the
 * reflection lines sit at the cell edges (±cellAngle / 2) and every
 * `segmentAngle / 2` after them, so the fold is continuous across each seam.
 * The GPU feedback shader's `foldCell` is the per-pixel twin of this function.
 */
export function foldAngle(geometry: KaleidoWedgeGeometry, theta: number): number {
  const seg = geometry.segmentAngle;
  let phi = theta - seg * Math.floor(theta / seg + 0.5);
  if (geometry.mirrored && Math.abs(phi) > seg / 4) phi = Math.sign(phi) * seg / 2 - phi;
  return phi;
}

/** One copy of the unit cell that tiles the field: rotate, after an optional y flip. */
export interface KaleidoWedgeCopy {
  rotation: number;
  mirrored: boolean;
}

/**
 * The copies of the unit cell that tile the circle — the inverse of
 * `foldAngle`. A plain copy at `rotation` maps cell angle `a` to
 * `rotation + a`; a mirrored copy maps it to `rotation - a`. The Canvas 2D
 * fallback draws these; the GPU folds per pixel instead.
 */
export function wedgeCopies(geometry: KaleidoWedgeGeometry): KaleidoWedgeCopy[] {
  const segments = Math.round((Math.PI * 2) / geometry.segmentAngle);
  const copies: KaleidoWedgeCopy[] = [];
  for (let i = 0; i < segments; i++) {
    copies.push({ rotation: i * geometry.segmentAngle, mirrored: false });
    if (geometry.mirrored) copies.push({ rotation: (i + 0.5) * geometry.segmentAngle, mirrored: true });
  }
  return copies;
}

/**
 * Whole-mandala rotation (radians) at time `t` (seconds into the replay
 * session). Applied only when the field is shown, never fed back, so spin is
 * independent of the feedback swirl.
 */
export function mandalaRotation(config: KaleidoConfig, t: number): number {
  return config.spin * (Math.PI / 180) * t;
}

/**
 * Spiral twist: rotate a design-space point around the center in proportion
 * to its distance from it, so stamps (and their feedback trail) follow a
 * spiral rather than a straight radial path. Zero spiral is the identity.
 */
export function applySpiral(config: KaleidoConfig, x: number, y: number): { x: number; y: number } {
  if (config.spiral === 0) return { x, y };
  const DEG = Math.PI / 180;
  const radius = Math.hypot(x, y);
  if (radius === 0) return { x, y };
  const angle = Math.atan2(y, x) + config.spiral * DEG * (radius / REFERENCE_HALF_HEIGHT);
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

/**
 * Output-pixel side of the square cell buffer both renderers accumulate the
 * feedback field in, centered on the frame: it must cover the frame's
 * farthest corner plus half a stamp, so fully visible content never leaves
 * the cell. Shared, so the GPU and Canvas 2D fields always have the same
 * pixel grid.
 */
export function cellSideFor(config: KaleidoConfig, width: number, height: number, design: CanvasSize): number {
  const px = Math.max(width / design.width, height / design.height);
  const corner = Math.hypot(design.width, design.height) / 2 * px;
  // Hybrid stamps are composited after the fold. A fixed margin keeps size
  // scrubs from resizing the field and restarting the generation clock.
  const margin = config.stampSymmetry === 'hybrid' ? 0.25 : config.sourceScale * (1 + config.scaleVariation);
  const stamp = margin * DESIGN_SHORT_SIDE * px / 2;
  return Math.min(4096, Math.ceil(2 * (corner + stamp + 2)));
}

export function radialCopy(config: KaleidoConfig, radius: number, index: number, time: number) {
  const angle = index * 2 * Math.PI / config.copies;
  const { x, y } = applySpiral(config, radius * Math.cos(angle), radius * Math.sin(angle));
  const rotation = config.orientation === 'radial'
    ? Math.atan2(y, x) + Math.PI / 2
    : -mandalaRotation(config, time);
  return { x, y, rotation };
}
