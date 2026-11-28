import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Library, Loader2, X } from 'lucide-react';
import type { VirtualFolder } from '../../types';
import { cn } from '../../lib/utils';
import { showLibrary } from '../../lib/appEvents';
import { assetRepository } from '../../lib/assetRepository';
import { useLibraryStore, virtualFolders } from '../../lib/virtualFolders';
import {
  LIBRARY_DESTINATION_RULES,
  classifyLibraryItem,
  countLibraryItems,
  describeLoadResult,
  describeNothingUsable,
  describeUsable,
  selectAcceptedFiles,
  type LibraryAcceptRule,
  type LibraryDestinationId,
  type LibraryItemCounts,
} from '../../lib/libraryDestinations';

/** A destination's existing `File[]` action. `name` is the virtual folder's name. */
export type LibraryLoadAction = (files: File[], name: string) => Promise<unknown>;

export interface LibraryFolderButtonProps {
  destination: LibraryDestinationId;
  /** Present only when the destination already appends from files. */
  onAdd?: LibraryLoadAction;
  /** Present only when the destination already replaces from files. */
  onReplace?: LibraryLoadAction;
  addLabel?: string;
  replaceLabel?: string;
  /**
   * The local "Load folder" control this button sits beside. Without it the
   * trigger renders as a full-width labelled button instead of an icon.
   */
  children?: ReactNode;
  /** Trigger text for the labelled (no `children`) form. */
  label?: string;
  disabled?: boolean;
  className?: string;
}

type Status =
  | { tone: 'busy'; message: string }
  | { tone: 'success' | 'warning' | 'error'; message: string };

const POPOVER_WIDTH = 256;
const POPOVER_MAX_HEIGHT = 360;
const VIEWPORT_MARGIN = 8;
// A clean load clears itself; skipped items, refusals, and errors stay until
// dismissed so the reason is not missed.
const SUCCESS_CLEAR_MS = 6000;

const MENU_ITEM = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent';

/**
 * Loads a library virtual folder into a folder destination through that
 * destination's existing action. The button supplies only `File[]`, the
 * folder name, and skipped-item counts; each mode keeps its import semantics.
 */
export default function LibraryFolderButton({
  destination,
  onAdd,
  onReplace,
  addLabel = 'Add',
  replaceLabel = 'Replace',
  children,
  label = 'Load from library',
  disabled = false,
  className,
}: LibraryFolderButtonProps) {
  const rule = LIBRARY_DESTINATION_RULES[destination];
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  // The open popover's anchor; null while closed.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  const [status, setStatus] = useState<Status | null>(null);
  const alive = useRef(true);
  const busy = status?.tone === 'busy';

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (status?.tone !== 'success') return;
    const timer = window.setTimeout(() => setStatus(null), SUCCESS_CLEAR_MS);
    return () => window.clearTimeout(timer);
  }, [status]);

  const close = useCallback((restoreFocus: boolean) => {
    setAnchor(null);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const load = async (folder: VirtualFolder, action: LibraryLoadAction) => {
    close(true);
    setStatus({ tone: 'busy', message: `Loading “${folder.name}”…` });
    try {
      // Re-read the manifest: the popover's copy can predate a Library edit.
      const current = await virtualFolders.get(folder.id);
      if (!current) throw new Error('It no longer exists.');
      const counts = countLibraryItems(current.items, rule);
      const refusal = describeNothingUsable(current.name, counts, rule);
      if (refusal) {
        if (alive.current) setStatus({ tone: 'warning', message: refusal });
        return;
      }
      // Throws before any destination state changes when a cached image is
      // missing, so a folder is never partially loaded.
      const files = await virtualFolders.folderToFiles(current.id);
      // Unmounted (mode switched, panel collapsed): drop the load instead of
      // writing into a destination that is no longer on screen.
      if (!alive.current) return;
      await action(selectAcceptedFiles(current.items, files, rule), current.name);
      if (!alive.current) return;
      const skipped = counts.total - counts.accepted;
      setStatus({ tone: skipped > 0 ? 'warning' : 'success', message: `“${current.name}”: ${describeLoadResult(counts, rule)}` });
    } catch (error) {
      console.error(`Could not load library folder "${folder.name}":`, error);
      if (!alive.current) return;
      const reason = error instanceof Error ? error.message : String(error);
      setStatus({ tone: 'error', message: `Couldn’t load “${folder.name}”. ${reason}` });
    }
  };

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      disabled={disabled}
      // Not `disabled` while busy: disabling the focused trigger would drop
      // focus to <body> right after the popover returned it here.
      aria-disabled={busy || undefined}
      onClick={(event) => {
        if (busy) return;
        const target = event.currentTarget;
        setAnchor((current) => (current ? null : target));
      }}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? popoverId : undefined}
      aria-label={children ? label : undefined}
      title={label}
      className={cn(
        'flex items-center justify-center gap-2 rounded-md border border-ui-border bg-ui-surface text-ui-text-muted transition-colors',
        'hover:bg-ui-surface-raised hover:text-ui-accent disabled:opacity-40 disabled:hover:bg-ui-surface disabled:hover:text-ui-text-muted aria-disabled:cursor-progress',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent',
        open && 'border-ui-accent text-ui-accent',
        children ? 'w-9 shrink-0 self-stretch' : 'w-full py-1.5 text-xs text-ui-text',
      )}
    >
      {busy ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : <Library className="size-3.5 shrink-0" />}
      {!children && <span className="truncate">{label}</span>}
    </button>
  );

  return (
    <div className={cn('space-y-1', className)}>
      {children ? (
        <div className="flex items-stretch gap-1.5">
          <div className="min-w-0 flex-1">{children}</div>
          {trigger}
        </div>
      ) : trigger}
      {status && <StatusLine status={status} onDismiss={() => setStatus(null)} />}
      {anchor && createPortal(
        <LibraryPopover
          id={popoverId}
          anchor={anchor}
          rule={rule}
          onAdd={onAdd}
          onReplace={onReplace}
          addLabel={addLabel}
          replaceLabel={replaceLabel}
          onChoose={(folder, action) => void load(folder, action)}
          onClose={close}
        />,
        document.body,
      )}
    </div>
  );
}

function StatusLine({ status, onDismiss }: { status: Status; onDismiss: () => void }) {
  const isProblem = status.tone === 'error' || status.tone === 'warning';
  return (
    <div
      role={status.tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-1.5 text-[10px] leading-snug',
        status.tone === 'error' ? 'text-red-400' : status.tone === 'warning' ? 'text-amber-300/90' : 'text-ui-text-subtle',
      )}
    >
      {isProblem && <AlertTriangle className="mt-px size-3 shrink-0" aria-hidden="true" />}
      <span className="min-w-0 flex-1 break-words">{status.message}</span>
      {status.tone !== 'busy' && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="shrink-0 rounded text-ui-text-subtle hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

interface LibraryPopoverProps {
  id: string;
  anchor: HTMLElement;
  rule: LibraryAcceptRule;
  onAdd?: LibraryLoadAction;
  onReplace?: LibraryLoadAction;
  addLabel: string;
  replaceLabel: string;
  onChoose: (folder: VirtualFolder, action: LibraryLoadAction) => void;
  onClose: (restoreFocus: boolean) => void;
}

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('button:not([disabled])'));
}

function LibraryPopover({ id, anchor, rule, onAdd, onReplace, addLabel, replaceLabel, onChoose, onClose }: LibraryPopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const folders = useLibraryStore((state) => state.folders);
  const libraryStatus = useLibraryStore((state) => state.status);
  const libraryError = useLibraryStore((state) => state.error);
  const [position, setPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(null);

  // The store is empty until something asks for the folder list.
  useEffect(() => {
    void useLibraryStore.getState().refresh();
  }, []);

  // Fixed positioning in a portal: the Stack sections scroll and clip, so an
  // in-flow absolute popover would be cut off. Flip above when there is more
  // room there, and follow the trigger when a panel scrolls or resizes.
  useLayoutEffect(() => {
    const place = () => {
      const popover = ref.current;
      if (!popover) return;
      const rect = anchor.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - VIEWPORT_MARGIN - 4;
      const above = rect.top - VIEWPORT_MARGIN - 4;
      const height = Math.min(popover.scrollHeight, POPOVER_MAX_HEIGHT);
      const placeBelow = below >= height || below >= above;
      const maxHeight = Math.max(120, Math.min(POPOVER_MAX_HEIGHT, placeBelow ? below : above));
      const rendered = Math.min(height, maxHeight);
      const top = placeBelow ? rect.bottom + 4 : rect.top - 4 - rendered;
      const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, window.innerWidth - POPOVER_WIDTH - VIEWPORT_MARGIN));
      setPosition((previous) =>
        previous && previous.top === top && previous.left === left && previous.maxHeight === maxHeight ? previous : { top, left, maxHeight },
      );
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchor, folders.length, libraryStatus]);

  // Focus the first choice once, after the first placement.
  const focused = useRef(false);
  useEffect(() => {
    const popover = ref.current;
    if (!popover || !position || focused.current) return;
    if (libraryStatus === 'loading' && folders.length === 0) return;
    focused.current = true;
    (focusableIn(popover)[0] ?? popover).focus();
  }, [position, libraryStatus, folders.length]);

  // Pointer down anywhere else closes without moving focus back, so the
  // click lands where the user aimed it.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (ref.current?.contains(event.target) || anchor.contains(event.target)) return;
      onClose(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [anchor, onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Keys belong to the popover: keep them from canvas shortcuts on window,
    // and from a surrounding modal (which closes on an Escape it sees).
    event.stopPropagation();
    const popover = ref.current;
    if (!popover) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose(true);
      return;
    }
    const items = focusableIn(popover);
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Tab') next = event.shiftKey ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
    if (next === null) return;
    event.preventDefault();
    items[next].focus();
  };

  const manageLibrary = () => {
    onClose(true);
    showLibrary();
  };

  return (
    <div
      ref={ref}
      id={id}
      role="dialog"
      aria-label="Load a library folder"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      style={{
        position: 'fixed',
        top: position?.top ?? -9999,
        left: position?.left ?? -9999,
        width: POPOVER_WIDTH,
        maxHeight: position?.maxHeight ?? POPOVER_MAX_HEIGHT,
        visibility: position ? 'visible' : 'hidden',
      }}
      className="z-50 flex flex-col overflow-hidden rounded-lg border border-ui-border bg-ui-panel text-ui-text shadow-2xl outline-none"
    >
      <div className="shrink-0 border-b border-ui-border px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-ui-text-muted">Library folders</div>
      {libraryStatus === 'error' ? (
        <p role="alert" className="px-3 py-3 text-[11px] text-red-400">Couldn’t read the library. {libraryError}</p>
      ) : folders.length === 0 ? (
        libraryStatus === 'ready' ? (
          <div className="px-3 py-4 text-center">
            <p className="text-[11px] text-ui-text-muted">No library folders yet.</p>
            <p className="mt-1 text-[10px] text-ui-text-subtle">Collect images from Are.na into a folder, then load it here.</p>
          </div>
        ) : (
          <p className="flex items-center gap-2 px-3 py-3 text-[11px] text-ui-text-subtle"><Loader2 className="size-3 animate-spin" />Loading folders…</p>
        )
      ) : (
        <ul ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1">
          {folders.map((folder) => (
            <FolderRow
              key={folder.id}
              folder={folder}
              rule={rule}
              root={listRef}
              onAdd={onAdd}
              onReplace={onReplace}
              addLabel={addLabel}
              replaceLabel={replaceLabel}
              onChoose={onChoose}
            />
          ))}
        </ul>
      )}
      <div className="shrink-0 border-t border-ui-border p-1">
        <button type="button" onClick={manageLibrary} className={cn('w-full rounded px-2 py-1.5 text-left text-[11px] text-ui-text-muted hover:bg-ui-surface hover:text-ui-text', MENU_ITEM)}>
          {folders.length === 0 && libraryStatus === 'ready' ? 'Open Library…' : 'Manage library…'}
        </button>
      </div>
    </div>
  );
}

interface FolderRowProps {
  folder: VirtualFolder;
  rule: LibraryAcceptRule;
  root: RefObject<HTMLUListElement | null>;
  onAdd?: LibraryLoadAction;
  onReplace?: LibraryLoadAction;
  addLabel: string;
  replaceLabel: string;
  onChoose: (folder: VirtualFolder, action: LibraryLoadAction) => void;
}

function FolderRow({ folder, rule, root, onAdd, onReplace, addLabel, replaceLabel, onChoose }: FolderRowProps) {
  const counts: LibraryItemCounts = useMemo(() => countLibraryItems(folder.items, rule), [folder.items, rule]);
  const usable = describeUsable(counts);
  // Prefer an item this destination can use, so the thumbnail previews what loads.
  const cover = useMemo(() => {
    const accepted = folder.items.find((item) => classifyLibraryItem(item, rule) === 'accepted');
    return (accepted ?? folder.items[0])?.contentHash ?? null;
  }, [folder.items, rule]);
  const muted = counts.accepted === 0;
  const body = (
    <>
      <FolderThumb hash={cover} root={root} />
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-[11px]', muted ? 'text-ui-text-muted' : 'text-ui-text')}>{folder.name}</span>
        <span className={cn('block truncate text-[9px]', muted ? 'text-amber-300/80' : 'text-ui-text-subtle')}>{usable}</span>
      </span>
    </>
  );

  if (onAdd && onReplace) {
    return (
      <li className="flex items-center gap-2 px-2 py-1">
        {body}
        <span className="flex shrink-0 gap-1">
          <button type="button" onClick={() => onChoose(folder, onAdd)} aria-label={`${addLabel}: ${folder.name}, ${usable}`} className={cn('rounded border border-ui-border px-1.5 py-1 text-[10px] text-ui-text-muted hover:border-ui-accent hover:text-ui-text', MENU_ITEM)}>
            {addLabel}
          </button>
          <button type="button" onClick={() => onChoose(folder, onReplace)} aria-label={`${replaceLabel}: ${folder.name}, ${usable}`} className={cn('rounded border border-ui-border px-1.5 py-1 text-[10px] text-ui-text-muted hover:border-ui-accent hover:text-ui-text', MENU_ITEM)}>
            {replaceLabel}
          </button>
        </span>
      </li>
    );
  }

  const action = onReplace ?? onAdd;
  const actionLabel = onReplace ? replaceLabel : addLabel;
  if (!action) return null;
  return (
    <li>
      <button
        type="button"
        onClick={() => onChoose(folder, action)}
        aria-label={`${actionLabel}: ${folder.name}, ${usable}`}
        title={`${actionLabel} with “${folder.name}”`}
        className={cn('flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-ui-surface', MENU_ITEM)}
      >
        {body}
      </button>
    </li>
  );
}

/**
 * First-item thumbnail read from the asset repository once its row scrolls
 * into view; the object URL is revoked when the row unmounts. Library GIFs are
 * often several MB, so rows below the fold never read their blob.
 */
function FolderThumb({ hash, root }: { hash: string | null; root: RefObject<HTMLUListElement | null> }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || !hash) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { root: root.current, rootMargin: '48px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hash, root]);

  useEffect(() => {
    if (!visible || !hash) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    assetRepository.get(hash).then(
      (asset) => {
        if (cancelled) return;
        if (!asset) {
          setMissing(true);
          return;
        }
        objectUrl = URL.createObjectURL(asset.blob);
        setUrl(objectUrl);
      },
      (error: unknown) => {
        console.error('Could not read a cached library image:', error);
        if (!cancelled) setMissing(true);
      },
    );
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl(null);
      setMissing(false);
    };
  }, [hash, visible]);

  return (
    <span ref={ref} className="relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded bg-black ring-1 ring-ui-border">
      {url && <img src={url} alt="" className="size-full object-cover" draggable={false} />}
      {!hash && <Library className="size-3.5 text-ui-text-subtle" aria-hidden="true" />}
      {missing && <span className="absolute inset-0 flex items-center justify-center text-[7px] text-red-300">missing</span>}
    </span>
  );
}
