import { RotateCcw } from 'lucide-react';
import { useRef } from 'react';
import { cn } from '../../lib/utils';
import { snapSliderValue } from '../../lib/sliderScale';

export interface XYPadProps {
  label: string;
  x: number;
  y: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  step?: number;
  onChange: (x: number, y: number) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  onReset?: () => void;
  className?: string;
}

/**
 * Compact 2D pad for paired X/Y spatial parameters (camera pan, vanishing aim,
 * tunnel curve) with pointer capture, keyboard nudging, and a zero reset.
 */
export default function XYPad({
  label,
  x,
  y,
  minX,
  maxX,
  minY,
  maxY,
  step = 10,
  onChange,
  onDragStart,
  onDragEnd,
  onReset,
  className
}: XYPadProps) {
  const padRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const normX = maxX === minX ? 0.5 : clamp01((x - minX) / (maxX - minX));
  const normY = maxY === minY ? 0.5 : clamp01((y - minY) / (maxY - minY));
  const zeroX = maxX === minX ? 0.5 : clamp01((0 - minX) / (maxX - minX));
  const zeroY = maxY === minY ? 0.5 : clamp01((0 - minY) / (maxY - minY));
  const isCentered = x === 0 && y === 0;

  const commitFromClient = (clientX: number, clientY: number) => {
    const el = padRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const rx = clamp01((clientX - rect.left) / rect.width);
    const ry = clamp01((clientY - rect.top) / rect.height);
    const nextX = snapSliderValue(minX + rx * (maxX - minX), minX, maxX, step);
    const nextY = snapSliderValue(minY + ry * (maxY - minY), minY, maxY, step);
    onChange(nextX, nextY);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    commitFromClient(e.clientX, e.clientY);
    onDragStart?.();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    commitFromClient(e.clientX, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onDragEnd?.();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const mult = e.shiftKey ? 5 : 1;
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -step * mult;
    else if (e.key === 'ArrowRight') dx = step * mult;
    else if (e.key === 'ArrowUp') dy = -step * mult;
    else if (e.key === 'ArrowDown') dy = step * mult;
    else if (e.key === '0' || e.key === 'Home') {
      e.preventDefault();
      if (onReset) onReset();
      else onChange(0, 0);
      return;
    } else return;
    e.preventDefault();
    onChange(
      snapSliderValue(x + dx, minX, maxX, step),
      snapSliderValue(y + dy, minY, maxY, step)
    );
  };

  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <div className="flex items-center justify-between gap-1 text-[10px] text-ui-text-muted">
        <span className="truncate">{label}</span>
        <button
          type="button"
          disabled={isCentered}
          onClick={() => (onReset ? onReset() : onChange(0, 0))}
          title={`Reset ${label} to 0, 0`}
          aria-label={`Reset ${label} to center`}
          className="shrink-0 rounded p-0.5 text-ui-text-subtle transition-colors hover:bg-ui-surface-raised hover:text-ui-text disabled:opacity-30 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
        >
          <RotateCcw className="h-2.5 w-2.5" />
        </button>
      </div>
      <div
        ref={padRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuetext={`${Math.round(x)}, ${Math.round(y)}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
        className="relative h-24 w-full cursor-crosshair touch-none overflow-hidden rounded border border-ui-border bg-ui-canvas/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
      >
        {/* Origin crosshairs */}
        <div
          className="pointer-events-none absolute inset-y-0 w-px bg-ui-border-strong/60"
          style={{ left: `${zeroX * 100}%` }}
        />
        <div
          className="pointer-events-none absolute inset-x-0 h-px bg-ui-border-strong/60"
          style={{ top: `${zeroY * 100}%` }}
        />
        {/* Puck */}
        <div
          className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-ui-accent bg-ui-accent/30 shadow-[0_0_8px_rgba(0,0,0,0.6)]"
          style={{ left: `${normX * 100}%`, top: `${normY * 100}%` }}
        >
          <div className="absolute inset-1 rounded-full bg-ui-accent" />
        </div>
      </div>
      <div className="flex items-center justify-between font-mono text-[9px] tabular-nums text-ui-text-subtle">
        <span>X {Math.round(x)}</span>
        <span>Y {Math.round(y)}</span>
      </div>
    </div>
  );
}
