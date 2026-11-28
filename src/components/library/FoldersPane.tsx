import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Folder, GripVertical, Trash2 } from 'lucide-react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from '../../lib/utils';
import type { VirtualFolder, VirtualFolderItem } from '../../types';
import { assetRepository, type AssetUsage } from '../../lib/assetRepository';
import { formatBytes, pluralize } from '../../lib/libraryCopy';
import { MAX_FOLDER_NAME_LENGTH, useLibraryStore, virtualFolders } from '../../lib/virtualFolders';
import { SECONDARY_BUTTON } from './ArenaBrowser';

const DANGER_BUTTON = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-red-300 bg-red-950/40 hover:bg-red-900/50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent';

function errorMessage(error: unknown): string {
  // Library and repository errors are this app's own messages (no secrets).
  return error instanceof Error ? error.message : 'The library could not be updated.';
}

/** Bytes per folder (each distinct image counted once) and the repository total. */
function useStorageSizes(folders: VirtualFolder[]): { perFolder: Map<string, number>; usage: AssetUsage | null; error: string | null } {
  const [perFolder, setPerFolder] = useState<Map<string, number>>(new Map());
  const [usage, setUsage] = useState<AssetUsage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const sizes = new Map<string, number>();
        const byHash = new Map<string, number>();
        for (const folder of folders) {
          let total = 0;
          for (const hash of new Set(folder.items.map((item) => item.contentHash))) {
            let bytes = byHash.get(hash);
            if (bytes === undefined) {
              const meta = await assetRepository.getMeta(hash);
              bytes = meta ? meta.byteSize : 0;
              byHash.set(hash, bytes);
            }
            total += bytes;
          }
          sizes.set(folder.id, total);
        }
        const totals = await assetRepository.usage();
        if (cancelled) return;
        setPerFolder(sizes);
        setUsage(totals);
        setError(null);
      } catch (caught) {
        if (!cancelled) setError(errorMessage(caught));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [folders]);

  return { perFolder, usage, error };
}

export default function FoldersPane() {
  const { folders, status, error } = useLibraryStore();
  const [openId, setOpenId] = useState<string | null>(null);
  const sizes = useStorageSizes(folders);
  const open = folders.find((folder) => folder.id === openId) ?? null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
      {error && <p role="alert" className="mb-2 text-[11px] text-red-400">{error}</p>}
      {sizes.error && <p role="alert" className="mb-2 text-[11px] text-red-400">{sizes.error}</p>}
      {open ? (
        <FolderDetail key={open.id} folder={open} bytes={sizes.perFolder.get(open.id) ?? null} onBack={() => setOpenId(null)} />
      ) : (
        <div className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <h4 className="text-xs font-semibold text-ui-text-muted uppercase tracking-wider">Folders</h4>
            {sizes.usage && (
              <span className="text-[11px] text-ui-text-subtle">
                {formatBytes(sizes.usage.bytes)} used on this device · {pluralize(sizes.usage.count, 'image')}
              </span>
            )}
          </div>
          {status === 'loading' && folders.length === 0 && <p className="text-xs text-ui-text-subtle">Loading folders…</p>}
          {status === 'ready' && folders.length === 0 && (
            <p className="text-xs text-ui-text-subtle">No folders yet. Select images under Browse Are.na, then choose Add to folder.</p>
          )}
          <ul className="space-y-1">
            {folders.map((folder) => {
              const bytes = sizes.perFolder.get(folder.id);
              return (
                <li key={folder.id}>
                  <button
                    type="button"
                    onClick={() => setOpenId(folder.id)}
                    className="flex w-full items-center gap-3 rounded-lg border border-ui-border bg-ui-canvas/50 px-3 py-2 text-left transition-colors hover:border-ui-border-strong hover:bg-ui-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  >
                    <Folder className="w-4 h-4 shrink-0 text-ui-text-subtle" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-ui-text">{folder.name}</span>
                      <span className="block text-[10px] text-ui-text-subtle">
                        {pluralize(folder.items.length, 'item')}
                        {bytes !== undefined && ` · ${formatBytes(bytes)}`}
                      </span>
                    </span>
                    <ChevronRight className="w-3.5 h-3.5 text-ui-text-subtle" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="text-[10px] text-ui-text-subtle">
            Library images are stored on this device only. In a browser, clearing this site’s data deletes them.
          </p>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- detail

function FolderDetail({ folder, bytes, onBack }: { folder: VirtualFolder; bytes: number | null; onBack: () => void }) {
  const [name, setName] = useState(folder.name);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  // Local order so a drop renders immediately; reconciled from the store after the write.
  const [order, setOrder] = useState(() => folder.items.map((item) => item.id));
  const nameId = useId();
  const backRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setOrder(folder.items.map((item) => item.id));
  }, [folder.items]);

  useEffect(() => {
    setName(folder.name);
  }, [folder.name]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const itemsById = new Map(folder.items.map((item) => [item.id, item]));
  const ordered = order.flatMap((id) => {
    const item = itemsById.get(id);
    return item ? [item] : [];
  });

  const rename = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || name.trim() === folder.name) return;
    setError(null);
    try {
      await virtualFolders.rename(folder.id, name);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const onDragEnd = async ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = order.indexOf(String(active.id));
    const to = order.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    const next = arrayMove(order, from, to);
    setOrder(next);
    setError(null);
    try {
      await virtualFolders.reorder(folder.id, next);
    } catch (caught) {
      setOrder(folder.items.map((item) => item.id));
      setError(errorMessage(caught));
    }
  };

  const remove = async (item: VirtualFolderItem) => {
    setError(null);
    try {
      await virtualFolders.removeItem(folder.id, item.id);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const deleteFolder = async () => {
    setBusy(true);
    setError(null);
    try {
      await virtualFolders.delete(folder.id);
      onBack();
    } catch (caught) {
      setBusy(false);
      setError(errorMessage(caught));
    }
  };

  return (
    <div className="space-y-3">
      <button ref={backRef} type="button" onClick={onBack} className="inline-flex items-center gap-1 rounded text-xs text-ui-text-muted hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">
        <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
        All folders
      </button>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <form onSubmit={rename} className="min-w-0 flex-1 space-y-1">
          <label htmlFor={nameId} className="block text-[11px] text-ui-text-muted">Folder name</label>
          <div className="flex gap-2">
            <input
              id={nameId}
              value={name}
              maxLength={MAX_FOLDER_NAME_LENGTH}
              onChange={(event) => setName(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-ui-border-strong bg-ui-canvas px-3 py-1.5 text-xs text-ui-text outline-none focus:ring-2 focus:ring-ui-accent"
            />
            <button type="submit" disabled={!name.trim() || name.trim() === folder.name} className={SECONDARY_BUTTON}>Rename</button>
          </div>
        </form>
        {!confirmDelete && (
          <button type="button" onClick={() => setConfirmDelete(true)} className={DANGER_BUTTON}>
            <Trash2 className="w-3.5 h-3.5" />
            Delete folder
          </button>
        )}
      </div>

      {confirmDelete && (
        <div role="alertdialog" aria-labelledby={`${nameId}-delete`} className="space-y-2 rounded-lg border border-red-900/60 bg-red-950/30 px-3 py-2">
          <p id={`${nameId}-delete`} className="text-[11px] text-red-200">
            Delete “{folder.name}”? Its {pluralize(folder.items.length, 'image')} are removed from this device unless another folder uses them. Projects that already loaded them keep their copies. This can’t be undone.
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void deleteFolder()} disabled={busy} className={DANGER_BUTTON}>Delete folder</button>
            <button type="button" onClick={() => setConfirmDelete(false)} className={SECONDARY_BUTTON}>Keep it</button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="text-[11px] text-red-400">{error}</p>}

      <div className="text-[10px] text-ui-text-subtle">
        {pluralize(folder.items.length, 'item')}
        {bytes !== null && ` · ${formatBytes(bytes)}`} · drag the handle (or focus it and press Space, then the arrow keys) to reorder
      </div>

      {ordered.length === 0 ? (
        <p className="text-xs text-ui-text-subtle">This folder is empty.</p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(event) => void onDragEnd(event)}>
          <SortableContext items={order} strategy={verticalListSortingStrategy}>
            <ul className="space-y-1">
              {ordered.map((item, index) => (
                <FolderItemRow key={item.id} item={item} index={index} onRemove={() => void remove(item)} />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}

function FolderItemRow({ item, index, onRemove }: { item: VirtualFolderItem; index: number; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const provenance = item.provenance;
  const label = item.name || `Item ${index + 1}`;
  const format = item.mimeType.replace('image/', '').replace('jpeg', 'jpg').toUpperCase();

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn('group flex items-center gap-2 rounded-md border border-transparent p-1.5 hover:border-ui-border hover:bg-ui-surface', isDragging && 'relative z-10 border-ui-border bg-ui-surface')}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        onKeyDown={(event) => {
          // Escape cancels a keyboard drag (dnd-kit listens on document); mark
          // it handled so the modal doesn't also close.
          if (isDragging && event.key === 'Escape') event.preventDefault();
          listeners?.onKeyDown?.(event);
        }}
        aria-label={`Reorder ${label}`}
        className="cursor-grab rounded p-0.5 text-ui-text-subtle transition-colors hover:text-ui-text active:cursor-grabbing focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
      >
        <GripVertical className="size-3.5" />
      </button>
      <LocalThumb hash={item.contentHash} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[11px] text-ui-text" title={label}>{label}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[9px] text-ui-text-subtle">
          <span>
            {format}
            {item.animated ? ' · animated' : ''}
            {item.width && item.height ? ` · ${item.width}×${item.height}` : ''}
          </span>
          {provenance && (
            <>
              <a
                href={`https://www.are.na/block/${encodeURIComponent(provenance.blockId)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 rounded hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                title={provenance.channelSlug ? `From the Are.na channel ${provenance.channelSlug}` : 'From Are.na'}
              >
                Are.na block {provenance.blockId}
                <ExternalLink className="size-2.5" aria-hidden="true" />
              </a>
              {provenance.sourceUrl && (
                <a
                  href={provenance.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-[16rem] items-center gap-0.5 truncate rounded hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  title={provenance.sourceUrl}
                >
                  Source
                  <ExternalLink className="size-2.5" aria-hidden="true" />
                </a>
              )}
            </>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${label} from the folder`}
        title={`Remove ${label}`}
        className="p-1 rounded text-ui-text-subtle opacity-0 transition-colors hover:text-red-400 group-hover:opacity-100 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
      >
        <Trash2 className="size-3.5" />
      </button>
    </li>
  );
}

/**
 * A cached image, read from the repository only once it scrolls into view.
 * The object URL is revoked when the row unmounts or the hash changes.
 */
function LocalThumb({ hash }: { hash: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '200px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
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
    };
  }, [hash, visible]);

  return (
    <div ref={ref} className="relative size-10 shrink-0 overflow-hidden rounded bg-black ring-1 ring-ui-border">
      {url && <img src={url} alt="" className="size-full object-cover" draggable={false} />}
      {missing && <span className="absolute inset-0 flex items-center justify-center text-[8px] text-red-300">missing</span>}
    </div>
  );
}
