import { memo, useRef, type KeyboardEvent } from 'react';
import { useVisible } from './useVisible';
import { Check, Folder, Lock, Globe, Users } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { ArenaChannel, ArenaChannelVisibility, ArenaImageBlock } from '../../lib/arena';
import { arenaThumbnailKind } from '../../lib/arenaBrowse';
import { formatBytes, pluralize } from '../../lib/libraryCopy';
import Preview from './Preview';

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

function formatLabel(block: ArenaImageBlock): string {
  return block.original.contentType.replace('image/', '').replace('jpeg', 'jpg').toUpperCase();
}

export interface ImageTileProps {
  block: ArenaImageBlock;
  selected: boolean;
  /** Null when selectable; otherwise why the block can't be imported. */
  disabledReason: string | null;
  previews: boolean;
  onToggle: (block: ArenaImageBlock, shift: boolean) => void;
}

export const ImageTile = memo(function ImageTile({ block, selected, disabledReason, previews, onToggle }: ImageTileProps) {
  const light = arenaThumbnailKind(block.thumbUrl) === 'light';
  const ref = useRef<HTMLButtonElement>(null);
  const visible = useVisible(ref);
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
        if (!disabled) onToggle(block, event.shiftKey);
      }}
      onKeyDown={(event) => {
        // Handled here (not via the synthesized click) so Shift is honored for range selection.
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (!disabled) onToggle(block, event.shiftKey);
        }
      }}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-lg border text-left transition-colors',
        TILE_FOCUS,
        disabled ? 'cursor-not-allowed border-ui-border opacity-40' : 'border-ui-border hover:border-ui-border-strong',
        selected && 'border-ui-accent ring-1 ring-ui-accent',
      )}
    >
      <div className="relative aspect-square w-full overflow-hidden bg-black">
        {visible && !disabled ? (
          <Preview source={block} automatic={light || previews}>
            <Placeholder label={formatLabel(block)} sub={sizeLabel} />
          </Preview>
        ) : visible && <Placeholder label={formatLabel(block)} sub={sizeLabel} />}
        {visible && isGif && (
          <span className="absolute left-1 top-1 rounded bg-black/80 px-1 font-mono text-[8px] font-semibold text-ui-text">GIF</span>
        )}
        {visible && !disabled && (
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
});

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
