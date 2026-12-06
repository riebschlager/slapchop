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
 * Rotation (radians) placing the unit cell's bisector for `segmentIndex` at
 * time `t` (seconds into the replay session). Pure, so the Canvas 2D
 * fallback, the GPU pass 2, and structural-parity tests all agree.
 */
export function segmentRotation(
  geometry: KaleidoWedgeGeometry,
  config: KaleidoConfig,
  segmentIndex: number,
  t: number
): number {
  const DEG = Math.PI / 180;
  return segmentIndex * geometry.segmentAngle + config.spin * DEG * t;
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
  const stamp = config.sourceScale * DESIGN_SHORT_SIDE * (1 + config.scaleVariation) * px / 2;
  return Math.min(4096, Math.ceil(2 * (corner + stamp + 2)));
}
