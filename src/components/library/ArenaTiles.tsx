import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Folder, ImageOff, Lock, Globe, Users } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { ArenaChannel, ArenaChannelVisibility, ArenaImageBlock } from '../../lib/arena';
import { PREVIEW_DWELL_MS, arenaThumbnailKind } from '../../lib/arenaBrowse';
import { formatBytes, pluralize } from '../../lib/libraryCopy';
import { createStillCache } from '../../lib/stillCache';

export const TILE_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2';
const TILE_FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent focus-visible:ring-offset-1 focus-visible:ring-offset-ui-panel';

/**
 * Arrow-key movement between tiles (`[data-tile]`) in a CSS grid. Columns are
 * read from the computed template so it follows the responsive layout.
 */
export function onGridArrowKey(event: KeyboardEvent<HTMLElement>): void {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
  if (!keys.includes(event.key)) return;
  const grid = event.currentTarget;
  const tiles = Array.from(grid.querySelectorAll<HTMLElement>('[data-tile]'));
  const index = tiles.findIndex((tile) => tile === document.activeElement);
  if (index === -1) return;
  const columns = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key] ?? 0;
  const next = tiles[index + step];
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

// --------------------------------------------------------------- channel

const VISIBILITY: Record<ArenaChannelVisibility, { label: string; Icon: typeof Lock }> = {
  public: { label: 'Public', Icon: Globe },
  closed: { label: 'Closed', Icon: Users },
  private: { label: 'Private', Icon: Lock },
};

export function VisibilityBadge({ visibility }: { visibility: ArenaChannelVisibility }) {
  const { label, Icon } = VISIBILITY[visibility];
  return (
    <span className="inline-flex items-center gap-1 rounded bg-ui-surface px-1.5 py-0.5 text-[9px] font-medium text-ui-text-muted" title={`${label} channel`}>
      <Icon className="w-2.5 h-2.5" aria-hidden="true" />
      {label}
    </span>
  );
}

export function channelCountLabel(channel: ArenaChannel): string {
  const parts = [pluralize(channel.counts.blocks, 'block')];
  if (channel.counts.channels > 0) parts.push(pluralize(channel.counts.channels, 'channel'));
  return parts.join(' · ');
}

/** A channel card ("My channels") or a nested channel inside a channel's contents. */
export function ChannelTile({ channel, onOpen, variant = 'card' }: { channel: ArenaChannel; onOpen: () => void; variant?: 'card' | 'tile' }) {
  return (
    <button
      type="button"
      data-tile
      onClick={onOpen}
      className={cn(
        'group flex flex-col justify-between gap-2 rounded-lg border border-ui-border bg-ui-canvas/60 p-2.5 text-left transition-colors hover:border-ui-border-strong hover:bg-ui-surface',
        variant === 'tile' && 'aspect-square',
        TILE_FOCUS,
      )}
    >
      <Folder className="w-4 h-4 text-ui-text-subtle group-hover:text-ui-text" aria-hidden="true" />
      <div className="min-w-0">
        <div className="truncate text-xs font-medium text-ui-text" title={channel.title || channel.slug}>{channel.title || channel.slug}</div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <VisibilityBadge visibility={channel.visibility} />
          <span className="text-[10px] text-ui-text-subtle">{channelCountLabel(channel)}</span>
        </div>
      </div>
    </button>
  );
}

// ----------------------------------------------------------------- image

function Placeholder({ label, sub }: { label: string; sub?: string }) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-ui-surface to-ui-canvas text-ui-text-subtle">
      <span className="text-[11px] font-semibold tracking-wider">{label}</span>
      {sub && <span className="text-[9px] font-mono">{sub}</span>}
    </div>
  );
}

// Stills of heavy (original-host) thumbnails, captured from the frame showing
// when the original finishes loading, so a tile keeps a picture after the
// pointer leaves. Session-scoped and bounded: 240 px WebP stills are a few KB
// each, and evicted object URLs are revoked.
const STILL_SHORT_SIDE = 240;
const stills = createStillCache(300, (objectUrl) => URL.revokeObjectURL(objectUrl));

function captureStill(img: HTMLImageElement, key: string, onReady: (objectUrl: string) => void): void {
  if (stills.get(key) !== null) return;
  const { naturalWidth: width, naturalHeight: height } = img;
  if (width < 1 || height < 1) return;
  const scale = Math.min(1, STILL_SHORT_SIDE / Math.min(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return;
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  try {
    canvas.toBlob((blob) => {
      if (!blob || stills.get(key) !== null) return;
      const objectUrl = URL.createObjectURL(blob);
      stills.set(key, objectUrl);
      onReady(objectUrl);
    }, 'image/webp', 0.8);
  } catch (error) {
    // The host didn't grant CORS for this image, so the canvas is tainted;
    // the tile simply keeps its placeholder.
    if (error instanceof DOMException && error.name === 'SecurityError') return;
    throw error;
  }
}

/**
 * Thumbnail with the heavy-thumbnail policy: a thumbnail served from the
 * originals host (a full, possibly multi-megabyte GIF) only loads when
 * previews are on for the channel, or after the pointer or focus rests on
 * the tile. Removing the <img> on leave lets the browser drop the download; once the
 * original has loaded, a captured still replaces the placeholder.
 */
function Thumbnail({ url, label, sizeLabel, previews, active }: { url: string | null; label: string; sizeLabel?: string; previews: boolean; active: boolean }) {
  const kind = arenaThumbnailKind(url);
  const [dwelled, setDwelled] = useState(false);
  const [failed, setFailed] = useState(false);
  const [still, setStill] = useState(() => (kind === 'heavy' && url !== null ? stills.get(url) : null));

  useEffect(() => {
    if (kind !== 'heavy' || previews || !active) {
      setDwelled(false);
      return;
    }
    const timer = window.setTimeout(() => setDwelled(true), PREVIEW_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [kind, previews, active]);

  if (kind === 'none' || url === null) return <Placeholder label={label} sub={sizeLabel} />;
  if (failed) {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1 bg-ui-canvas text-ui-text-subtle">
        <ImageOff className="w-4 h-4" aria-hidden="true" />
        <span className="text-[9px]">No preview</span>
      </div>
    );
  }
  const animate = kind === 'light' || previews || dwelled;
  if (!animate) {
    return still ? <img src={still} alt="" draggable={false} className="size-full object-cover" /> : <Placeholder label={label} sub={sizeLabel} />;
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      // CORS (the originals host sends access-control-allow-origin: *) keeps
      // the canvas untainted so a still can be captured.
      crossOrigin={kind === 'heavy' ? 'anonymous' : undefined}
      draggable={false}
      onLoad={kind === 'heavy' ? (event) => captureStill(event.currentTarget, url, setStill) : undefined}
      onError={() => setFailed(true)}
      className="size-full object-cover"
    />
  );
}

function formatLabel(block: ArenaImageBlock): string {
  return block.original.contentType.replace('image/', '').replace('jpeg', 'jpg').toUpperCase();
}

export interface ImageTileProps {
  block: ArenaImageBlock;
  selected: boolean;
  /** Null when selectable; otherwise why the block can't be imported. */
  disabledReason: string | null;
  previews: boolean;
  onToggle: (shift: boolean) => void;
}

export function ImageTile({ block, selected, disabledReason, previews, onToggle }: ImageTileProps) {
  const [active, setActive] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const title = block.title?.trim() || block.original.filename || `Block ${block.id}`;
  const isGif = block.original.contentType === 'image/gif';
  const sizeLabel = block.original.bytes !== null ? formatBytes(block.original.bytes) : undefined;
  const disabled = disabledReason !== null;

  return (
    <button
      ref={ref}
      type="button"
      data-tile
      aria-pressed={disabled ? undefined : selected}
      aria-disabled={disabled || undefined}
      aria-label={`${title}${isGif ? ', GIF' : ''}${sizeLabel ? `, ${sizeLabel}` : ''}${disabled ? `. ${disabledReason}` : ''}`}
      title={disabled ? `${title}: ${disabledReason}` : title}
      onClick={(event) => {
        if (!disabled) onToggle(event.shiftKey);
      }}
      onKeyDown={(event) => {
        // Handled here (not via the synthesized click) so Shift is honored for range selection.
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (!disabled) onToggle(event.shiftKey);
        }
      }}
      onPointerEnter={() => setActive(true)}
      onPointerLeave={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-lg border text-left transition-colors',
        TILE_FOCUS,
        disabled ? 'cursor-not-allowed border-ui-border opacity-40' : 'border-ui-border hover:border-ui-border-strong',
        selected && 'border-ui-accent ring-1 ring-ui-accent',
      )}
    >
      <div className="relative aspect-square w-full overflow-hidden bg-black">
        <Thumbnail url={block.thumbUrl} label={formatLabel(block)} sizeLabel={sizeLabel} previews={previews} active={active && !disabled} />
        {isGif && (
          <span className="absolute left-1 top-1 rounded bg-black/80 px-1 font-mono text-[8px] font-semibold text-ui-text">GIF</span>
        )}
        {!disabled && (
          <span
            aria-hidden="true"
            className={cn(
              'absolute right-1 top-1 flex size-4 items-center justify-center rounded border transition-colors',
              selected ? 'border-ui-accent bg-ui-accent text-ui-accent-contrast' : 'border-white/40 bg-black/50 text-transparent group-hover:border-white/70',
            )}
          >
            <Check className="size-3" />
          </span>
        )}
      </div>
      <div className="min-w-0 px-1.5 py-1">
        <div className="truncate text-[10px] text-ui-text">{title}</div>
        <div className="truncate text-[9px] text-ui-text-subtle">{disabled ? disabledReason : sizeLabel ?? formatLabel(block)}</div>
      </div>
    </button>
  );
}

/** A block that can't be imported (text, link, video embed …), shown greyed with its reason. */
export function UnsupportedTile({ title, reason }: { title: string; reason: string }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-ui-border opacity-40" title={`${title}: ${reason}`}>
      <div className="aspect-square w-full">
        <Placeholder label="—" />
      </div>
      <div className="min-w-0 px-1.5 py-1">
        <div className="truncate text-[10px] text-ui-text">{title}</div>
        <div className="truncate text-[9px] text-ui-text-subtle">{reason}</div>
      </div>
    </div>
  );
}
