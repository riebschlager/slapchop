import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, ExternalLink, FolderPlus, Loader2, RotateCw, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import type { VirtualFolder } from '../../types';
import { arenaImportCandidate, type ArenaImportCandidate } from '../../lib/arena';
import type { RemoteImportResult } from '../../lib/assetImport';
import { assetRepository } from '../../lib/assetRepository';
import { importArenaToFolder, type ArenaImportOutcome, type FolderTarget } from '../../lib/arenaLibraryImport';
import { browserFetchBytes } from '../../lib/browserFetchBytes';
import { formatBytes, importResultCopy, pluralize } from '../../lib/libraryCopy';
import { useLibraryStore, virtualFolders } from '../../lib/virtualFolders';
import { SECONDARY_BUTTON, type SelectedBlock } from './ArenaBrowser';

const PRIMARY_BUTTON = 'inline-flex items-center gap-1.5 px-3 py-1.5 bg-ui-accent hover:bg-ui-accent-hover disabled:opacity-50 disabled:cursor-not-allowed text-ui-accent-contrast font-semibold rounded-lg text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent focus-visible:ring-offset-2 focus-visible:ring-offset-ui-panel';

interface Failure {
  candidate: ArenaImportCandidate;
  message: string;
  retryable: boolean;
}

type ImportState =
  | { kind: 'idle' }
  | { kind: 'running'; folderName: string; completed: number; total: number; failed: number }
  | { kind: 'done'; summary: string };

function blockUrl(id: number): string {
  return `https://www.are.na/block/${id}`;
}

function candidateTitle(candidate: ArenaImportCandidate): string {
  return candidate.block.title?.trim() || candidate.block.original.filename || `Block ${candidate.block.id}`;
}

function summarize(outcome: ArenaImportOutcome, folderName: string, failures: number): string {
  if (outcome.cancelled) return 'Import cancelled. Nothing was added.';
  const parts = [`Added ${pluralize(outcome.added, 'image')} to “${folderName}”`];
  if (outcome.animated > 0) parts.push(`${outcome.animated} animated`);
  const duplicates = outcome.alreadyInFolder + outcome.skipped.length;
  if (duplicates > 0) parts.push(`${duplicates} already in the folder`);
  if (failures > 0) parts.push(`${pluralize(failures, 'failure')}`);
  return parts.join(' · ');
}

export interface SelectionTrayProps {
  selected: ReadonlyMap<string, SelectedBlock>;
  onRemove: (keys: string[]) => void;
  onClear: () => void;
}

/**
 * The cross-channel selection and the import that turns it into a folder.
 * Mounted for the modal's lifetime (not per tab), so switching to Folders
 * doesn't cancel an import; closing the modal does.
 */
export default function SelectionTray({ selected, onRemove, onClear }: SelectionTrayProps) {
  const folders = useLibraryStore((s) => s.folders);
  const [menuOpen, setMenuOpen] = useState(false);
  const [state, setState] = useState<ImportState>({ kind: 'idle' });
  const [failures, setFailures] = useState<Failure[]>([]);
  const [lastFolderId, setLastFolderId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const trayId = useId();

  // Closing the modal cancels an import in flight (and rolls it back).
  useEffect(() => () => controllerRef.current?.abort(), []);

  const entries = Array.from(selected.entries());
  const knownBytes = entries.reduce((sum, [, entry]) => sum + (entry.block.original.bytes ?? 0), 0);
  const unknownSizes = entries.filter(([, entry]) => entry.block.original.bytes === null).length;
  const running = state.kind === 'running';

  const run = async (candidates: ArenaImportCandidate[], target: FolderTarget, folderName: string, consumeKeys: string[]) => {
    const controller = new AbortController();
    controllerRef.current = controller;
    setMenuOpen(false);
    setError(null);
    setState({ kind: 'running', folderName, completed: 0, total: candidates.length, failed: 0 });
    let failed = 0;
    try {
      const outcome = await importArenaToFolder(
        candidates,
        target,
        { library: virtualFolders, assets: assetRepository, fetchBytes: browserFetchBytes },
        {
          signal: controller.signal,
          onFolder: (folder) => setLastFolderId(folder.id),
          onProgress: (progress) => {
            if (progress.result.kind !== 'ok') failed += 1;
            setState({ kind: 'running', folderName, completed: progress.completed, total: progress.total, failed });
          },
        },
      );
      if (controllerRef.current === controller) controllerRef.current = null;
      if (outcome.cancelled) {
        setState({ kind: 'done', summary: summarize(outcome, folderName, 0) });
        return;
      }
      const newFailures = outcome.results.flatMap((result: RemoteImportResult<ArenaImportCandidate>) => {
        const copy = importResultCopy(result);
        return copy ? [{ candidate: result.candidate, message: copy.message, retryable: copy.retryable }] : [];
      });
      setFailures(newFailures);
      setState({ kind: 'done', summary: summarize(outcome, outcome.folder?.name ?? folderName, newFailures.length) });
      // Everything that was attempted leaves the tray; failures stay listed below with Retry.
      onRemove(consumeKeys);
    } catch (caught) {
      if (controllerRef.current === controller) controllerRef.current = null;
      console.error('Library import failed:', caught);
      setState({ kind: 'idle' });
      // Storage and folder errors from this app's own modules carry no secrets.
      setError(caught instanceof Error ? caught.message : 'The import failed.');
    }
  };

  const startImport = (target: FolderTarget, folderName: string) => {
    const candidates = entries.map(([, entry]) => arenaImportCandidate(entry.block, entry.channelSlug));
    setFailures([]);
    void run(candidates, target, folderName, entries.map(([key]) => key));
  };

  const retry = (items: Failure[]) => {
    const folder = folders.find((f) => f.id === lastFolderId);
    if (!folder) {
      setError('The folder from the last import no longer exists. Select the blocks again and choose a folder.');
      return;
    }
    const retrying = new Set(items.map((item) => item.candidate.block.id));
    setFailures((current) => current.filter((item) => !retrying.has(item.candidate.block.id)));
    void run(items.map((item) => item.candidate), { kind: 'existing', folderId: folder.id }, folder.name, []);
  };

  if (selected.size === 0 && state.kind === 'idle' && failures.length === 0 && !error) return null;

  const retryable = failures.filter((failure) => failure.retryable);

  return (
    <section aria-label="Selection and import" className="shrink-0 border-t border-ui-border bg-ui-canvas/60 px-6 py-3 space-y-2">
      {selected.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              aria-expanded={expanded}
              aria-controls={trayId}
              className="inline-flex items-center gap-1 rounded font-semibold text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
            >
              <ChevronDown className={cn('w-3.5 h-3.5 transition-transform', !expanded && '-rotate-90')} aria-hidden="true" />
              {pluralize(selected.size, 'image')} selected
            </button>
            <span className="text-ui-text-subtle">
              · {formatBytes(knownBytes)}
              {unknownSizes > 0 && ` + ${unknownSizes} of unknown size`}
            </span>
            <button type="button" onClick={onClear} disabled={running} className="rounded px-1 text-ui-text-subtle hover:text-ui-text disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">
              Clear
            </button>
          </div>
          <AddToFolderMenu open={menuOpen} onOpenChange={setMenuOpen} disabled={running} folders={folders} onChoose={startImport} />
        </div>
      )}

      {selected.size > 0 && expanded && (
        <ul id={trayId} className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
          {entries.map(([key, entry]) => (
            <li key={key} className="inline-flex max-w-[14rem] items-center gap-1 rounded-full border border-ui-border bg-ui-surface py-0.5 pl-2 pr-0.5 text-[10px] text-ui-text-muted">
              <span className="truncate">{entry.block.title?.trim() || entry.block.original.filename || `Block ${entry.block.id}`}</span>
              <button
                type="button"
                onClick={() => onRemove([key])}
                disabled={running}
                aria-label={`Remove ${entry.block.title?.trim() || `block ${entry.block.id}`} from the selection`}
                className="rounded-full p-0.5 hover:bg-ui-surface-raised hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
              >
                <X className="w-3 h-3" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {state.kind === 'running' && (
        <div role="status" className="flex items-center justify-between gap-3 text-[11px] text-ui-text-muted">
          <span className="flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            Importing {state.completed} of {state.total} into “{state.folderName}”
            {state.failed > 0 && <span className="text-amber-300"> · {state.failed} failed</span>}
          </span>
          <button type="button" onClick={() => controllerRef.current?.abort()} className={SECONDARY_BUTTON}>
            <X className="w-3.5 h-3.5" />
            Cancel
          </button>
        </div>
      )}
      {state.kind === 'done' && (
        <div role="status" className="flex items-center justify-between gap-3 text-[11px] text-ui-text-muted">
          <span>{state.summary}</span>
          <button type="button" onClick={() => setState({ kind: 'idle' })} aria-label="Dismiss import summary" className="rounded p-0.5 text-ui-text-subtle hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-[11px] text-red-400">{error}</p>}

      {failures.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-amber-300">{pluralize(failures.length, 'image')} not imported</span>
            <div className="flex gap-2">
              {retryable.length > 1 && (
                <button type="button" disabled={running} onClick={() => retry(retryable)} className={SECONDARY_BUTTON}>
                  <RotateCw className="w-3.5 h-3.5" />
                  Retry {retryable.length}
                </button>
              )}
              <button type="button" onClick={() => setFailures([])} className={SECONDARY_BUTTON}>Dismiss</button>
            </div>
          </div>
          <ul className="max-h-32 space-y-1 overflow-y-auto">
            {failures.map((failure) => (
              <li key={failure.candidate.block.id} className="flex items-center gap-2 rounded border border-ui-border bg-ui-panel px-2 py-1 text-[10px]">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui-text">{candidateTitle(failure.candidate)}</span>
                  <span className="block text-ui-text-subtle">{failure.message}</span>
                </span>
                <a
                  href={blockUrl(failure.candidate.block.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 rounded text-ui-text-subtle hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  aria-label={`Open block ${failure.candidate.block.id} on Are.na`}
                >
                  <ExternalLink className="w-3 h-3" />
                </a>
                {failure.retryable && (
                  <button type="button" disabled={running} onClick={() => retry([failure])} className="rounded px-1.5 py-0.5 text-ui-text-muted hover:bg-ui-surface hover:text-ui-text disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">
                    Retry
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------ folder menu

function AddToFolderMenu({ open, onOpenChange, disabled, folders, onChoose }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled: boolean;
  folders: VirtualFolder[];
  onChoose: (target: FolderTarget, name: string) => void;
}) {
  const [name, setName] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const nameId = useId();

  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>('button, input')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) onOpenChange(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, onOpenChange]);

  const close = () => {
    onOpenChange(false);
    triggerRef.current?.focus();
  };

  const createAndAdd = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setName('');
    onChoose({ kind: 'new', name: trimmed }, trimmed);
  };

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => onOpenChange(!open)}
        className={PRIMARY_BUTTON}
      >
        Add to folder
        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={panelRef}
          id={menuId}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              // Close only the menu, not the modal.
              event.preventDefault();
              close();
            }
          }}
          className="absolute bottom-full right-0 z-20 mb-2 w-64 rounded-lg border border-ui-border-strong bg-ui-panel p-1.5 shadow-2xl"
        >
          {folders.length > 0 && (
            <ul aria-label="Existing folders" className="max-h-48 overflow-y-auto">
              {folders.map((folder) => (
                <li key={folder.id}>
                  <button
                    type="button"
                    onClick={() => onChoose({ kind: 'existing', folderId: folder.id }, folder.name)}
                    className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs text-ui-text hover:bg-ui-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
                  >
                    <span className="truncate">{folder.name}</span>
                    <span className="shrink-0 text-[10px] text-ui-text-subtle">{folder.items.length}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={createAndAdd} className={cn('space-y-1 p-1', folders.length > 0 && 'mt-1 border-t border-ui-border pt-2')}>
            <label htmlFor={nameId} className="block text-[10px] text-ui-text-muted">New folder</label>
            <div className="flex gap-1.5">
              <input
                id={nameId}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Folder name"
                maxLength={120}
                className="min-w-0 flex-1 rounded border border-ui-border-strong bg-ui-canvas px-2 py-1 text-xs text-ui-text outline-none focus:ring-2 focus:ring-ui-accent"
              />
              <button type="submit" disabled={!name.trim()} aria-label="Create folder and add" className="rounded bg-ui-surface px-2 text-ui-text-muted hover:text-ui-text disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent">
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
