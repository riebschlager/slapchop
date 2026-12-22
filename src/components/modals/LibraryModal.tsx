import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Loader2, Settings } from 'lucide-react';
import { SHOW_LIBRARY_EVENT, showSettings } from '../../lib/appEvents';
import { useArenaConnection } from '../../lib/arenaConnection';
import { useLibraryStore } from '../../lib/virtualFolders';
import Segmented from '../controls/Segmented';
import ArenaBrowser, { SECONDARY_BUTTON, type SelectedBlock, type SelectionApi } from '../library/ArenaBrowser';
import FoldersPane from '../library/FoldersPane';
import SelectionTray from '../library/SelectionTray';
import ModalShell from './ModalShell';

type Pane = 'browse' | 'folders';

const PANES = [
  { value: 'browse', label: 'Browse Are.na' },
  { value: 'folders', label: 'Folders' },
] as const;

/**
 * The image library: browse Are.na and manage virtual folders. Opens on
 * `slapchop:show-library` (header button, File menu). Library state lives in
 * IndexedDB and `useLibraryStore`, never in the document store or undo.
 */
export default function LibraryModal() {
  const account = useArenaConnection((s) => s.me?.id);
  const [open, setOpen] = useState(false);
  // The selection outlives the modal so it can be closed and reopened within
  // a session; it is lost on reload by design (nothing has been imported yet).
  const [selected, setSelected] = useState<ReadonlyMap<string, SelectedBlock>>(() => new Map());
  const [anchor, setAnchor] = useState<string | null>(null);

  useEffect(() => {
    setSelected(new Map());
    setAnchor(null);
  }, [account]);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(SHOW_LIBRARY_EVENT, show);
    return () => window.removeEventListener(SHOW_LIBRARY_EVENT, show);
  }, []);

  const apply = useCallback<SelectionApi['apply']>(({ add, remove, anchor: nextAnchor }) => {
    setSelected((current) => {
      const next = new Map(current);
      for (const key of remove) next.delete(key);
      for (const entry of add) {
        const key = String(entry.block.id);
        if (!next.has(key)) next.set(key, entry);
      }
      return next;
    });
    if (nextAnchor !== undefined) setAnchor(nextAnchor);
  }, []);

  const removeKeys = useCallback((keys: string[]) => {
    setSelected((current) => {
      const next = new Map(current);
      for (const key of keys) next.delete(key);
      return next;
    });
  }, []);

  if (!open) return null;
  return (
    <ModalShell title="Library" onClose={() => setOpen(false)} bare className="max-w-5xl h-[min(85vh,860px)]">
      <LibraryContent selection={{ selected, anchor, apply }} onRemove={removeKeys} onClear={() => setSelected(new Map())} />
    </ModalShell>
  );
}

function LibraryContent({ selection, onRemove, onClear }: { selection: SelectionApi; onRemove: (keys: string[]) => void; onClear: () => void }) {
  const [pane, setPane] = useState<Pane>('browse');
  const { status, me, error, restore } = useArenaConnection();
  const refreshFolders = useLibraryStore((s) => s.refresh);

  useEffect(() => {
    void refreshFolders();
    void restore();
  }, [refreshFolders, restore]);

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-3 px-6 pb-3">
        <Segmented label="Library section" options={PANES} value={pane} onChange={setPane} className="w-full max-w-xs" />
        {/* Settings (the Are.na token) is reached from here in the browser; the desktop app menu also has it. */}
        <button type="button" onClick={showSettings} className={SECONDARY_BUTTON}>
          <Settings className="w-3.5 h-3.5" />
          {status === 'connected' && me ? `@${me.slug}` : 'Settings'}
        </button>
      </div>

      {/* Both panes stay mounted so switching tabs keeps the channel position. */}
      <div className="flex min-h-0 flex-1 flex-col" hidden={pane !== 'browse'}>
        {status === 'connected' && me ? (
          // Keyed by account so Forget or a token swap drops the old account's views.
          <ArenaBrowser key={me.id} me={me} selection={selection} />
        ) : status === 'checking' ? (
          <p className="flex items-center gap-2 px-6 text-xs text-ui-text-subtle" role="status">
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            Connecting to Are.na…
          </p>
        ) : (
          <div className="mx-6 space-y-2 rounded-xl border border-ui-border bg-ui-canvas/50 p-4">
            <div className="text-sm font-semibold text-ui-text">Connect Are.na to browse your channels</div>
            <p className="text-[11px] text-ui-text-subtle">
              {error ? `${error.title}: ${error.detail}` : 'Add a personal access token in Settings. Your folders below work without a connection.'}
            </p>
            <button type="button" onClick={showSettings} className={SECONDARY_BUTTON}>
              <KeyRound className="w-3.5 h-3.5" />
              Open Settings
            </button>
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col" hidden={pane !== 'folders'}>
        <FoldersPane />
      </div>

      <SelectionTray key={me?.id} selected={selection.selected} onRemove={onRemove} onClear={onClear} />
    </>
  );
}
