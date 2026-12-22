import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, Loader2, Search, SquareCheck, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  ArenaError,
  arena,
  arenaCanSearch,
  createLatestRequest,
  isArenaBlockImportable,
  parseChannelRef,
  type ArenaChannel,
  type ArenaContentEntry,
  type ArenaImageBlock,
  type ArenaMe,
  type ArenaPageMeta,
  type LatestRequest,
} from '../../lib/arena';
import { applySelectionClick, arenaSelectionKey, arenaThumbnailKind } from '../../lib/arenaBrowse';
import { SELECT_ALL_PER_PAGE, SELECT_ALL_WARN_THRESHOLD, collectChannelImages, type SelectAllProgress } from '../../lib/arenaSelectAll';
import { useArenaConnection } from '../../lib/arenaConnection';
import { blockStateCopy, libraryErrorCopy, pluralize, unsupportedReasonCopy, type ErrorCopy } from '../../lib/libraryCopy';
import Toggle from '../controls/Toggle';
import { ChannelTile, ImageTile, TILE_GRID, UnsupportedTile, VisibilityBadge, channelCountLabel, onGridArrowKey } from './ArenaTiles';

/** Small pages: GIF channels serve multi-megabyte thumbnails, and reads are limited to 120/min. */
const PAGE_SIZE = 24;
const CHANNELS_PAGE_SIZE = 24;

const FIELD_CLASS = 'min-w-0 flex-1 bg-ui-canvas border border-ui-border-strong rounded-lg px-3 py-1.5 text-xs text-ui-text outline-none focus:ring-2 focus:ring-ui-accent disabled:opacity-60';
export const SECONDARY_BUTTON = 'inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-ui-surface hover:bg-ui-surface-raised disabled:opacity-50 disabled:cursor-not-allowed text-ui-text-muted hover:text-ui-text rounded-lg text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent';

export interface SelectedBlock {
  block: ArenaImageBlock;
  /** Empty for search results, which aren't tied to a channel. */
  channelSlug: string;
}

export interface SelectionApi {
  selected: ReadonlyMap<string, SelectedBlock>;
  anchor: string | null;
  apply: (change: { add: SelectedBlock[]; remove: string[]; anchor?: string }) => void;
}

interface Crumb {
  slug: string;
  title: string;
}

type View = { kind: 'home' } | { kind: 'channel'; trail: Crumb[] } | { kind: 'search'; query: string };

/** One latest-request lane for a view; cancelled when the view unmounts (navigation or close). */
function useLatestLane(): LatestRequest {
  const [lane] = useState(createLatestRequest);
  useEffect(() => () => lane.cancel(), [lane]);
  return lane;
}

function useBrowseErrors(): (error: unknown) => ErrorCopy | null {
  const markUnauthorized = useArenaConnection((s) => s.markUnauthorized);
  return useCallback(
    (error: unknown) => {
      if (error instanceof ArenaError && error.kind === 'unauthorized') markUnauthorized();
      return libraryErrorCopy(error, 'browse');
    },
    [markUnauthorized],
  );
}

function ErrorNote({ error, onRetry }: { error: ErrorCopy; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start justify-between gap-3 rounded-lg border border-red-900/60 bg-red-950/30 px-3 py-2">
      <div>
        <div className="text-xs font-semibold text-red-300">{error.title}</div>
        <div className="text-[11px] text-red-300/80">{error.detail}</div>
      </div>
      {onRetry && (
        <button type="button" onClick={onRetry} className={SECONDARY_BUTTON}>
          Try again
        </button>
      )}
    </div>
  );
}

function LoadMore({ meta, loading, onLoad, label }: { meta: ArenaPageMeta | null; loading: boolean; onLoad: () => void; label: string }) {
  if (!meta || (!meta.hasMore && !loading)) return null;
  return (
    <div className="flex items-center justify-center py-3">
      <button type="button" onClick={onLoad} disabled={loading} className={SECONDARY_BUTTON}>
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        {label}
        {meta.totalPages > 0 && <span className="text-ui-text-subtle">· page {meta.currentPage} of {meta.totalPages}</span>}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ root

export default function ArenaBrowser({ me, selection }: { me: ArenaMe; selection: SelectionApi }) {
  const [view, setView] = useState<View>({ kind: 'home' });

  const openChannel = (slug: string, title: string) =>
    setView((current) => ({ kind: 'channel', trail: [...(current.kind === 'channel' ? current.trail : []), { slug, title }] }));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <nav aria-label="Are.na location" className="flex shrink-0 flex-wrap items-center gap-1 px-6 pb-3 text-xs">
        <button
          type="button"
          onClick={() => setView({ kind: 'home' })}
          aria-current={view.kind === 'home' ? 'page' : undefined}
          className={cn('rounded px-1 py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent', view.kind === 'home' ? 'font-semibold text-ui-text' : 'text-ui-text-muted hover:text-ui-text')}
        >
          @{me.slug}
        </button>
        {view.kind === 'search' && (
          <>
            <ChevronRight className="w-3 h-3 text-ui-text-subtle" aria-hidden="true" />
            <span className="font-semibold text-ui-text" aria-current="page">Search “{view.query}”</span>
          </>
        )}
        {view.kind === 'channel' &&
          view.trail.map((crumb, index) => {
            const last = index === view.trail.length - 1;
            return (
              <Fragment key={`${crumb.slug}-${index}`}>
                <ChevronRight className="w-3 h-3 text-ui-text-subtle" aria-hidden="true" />
                <button
                  type="button"
                  disabled={last}
                  aria-current={last ? 'page' : undefined}
                  onClick={() => setView({ kind: 'channel', trail: view.trail.slice(0, index + 1) })}
                  title={crumb.slug}
                  className={cn('max-w-[14rem] truncate rounded px-1 py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent', last ? 'font-semibold text-ui-text' : 'text-ui-text-muted hover:text-ui-text')}
                >
                  {crumb.title}
                </button>
              </Fragment>
            );
          })}
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4">
        {view.kind === 'home' && <HomeView me={me} onOpenChannel={openChannel} onSearch={(query) => setView({ kind: 'search', query })} />}
        {view.kind === 'channel' && (
          // Keyed by position in the trail so navigating remounts the view,
          // which cancels its lane and any select-all in flight.
          <ChannelView
            key={view.trail.map((c) => c.slug).join('/')}
            slug={view.trail[view.trail.length - 1].slug}
            onOpenChannel={openChannel}
            onLoaded={(channel) =>
              setView((current) => {
                if (current.kind !== 'channel') return current;
                const trail = current.trail.slice();
                const lastCrumb = trail[trail.length - 1];
                if (lastCrumb.slug !== channel.slug && lastCrumb.slug !== String(channel.id)) return current;
                trail[trail.length - 1] = { slug: channel.slug, title: channel.title || channel.slug };
                return { kind: 'channel', trail };
              })
            }
            selection={selection}
          />
        )}
        {view.kind === 'search' && <SearchView key={view.query} me={me} query={view.query} selection={selection} />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ home

function HomeView({ me, onOpenChannel, onSearch }: { me: ArenaMe; onOpenChannel: (slug: string, title: string) => void; onSearch: (query: string) => void }) {
  const lane = useLatestLane();
  const toCopy = useBrowseErrors();
  const [channels, setChannels] = useState<ArenaChannel[]>([]);
  const [meta, setMeta] = useState<ArenaPageMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ErrorCopy | null>(null);
  const [ref, setRef] = useState('');
  const [refError, setRefError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const canSearch = arenaCanSearch(me);

  const load = useCallback(
    async (page: number) => {
      setLoading(true);
      setError(null);
      try {
        const result = await lane.run((signal) => arena.listMyChannels(me, page, { signal, per: CHANNELS_PAGE_SIZE }));
        if (!('value' in result)) return;
        setChannels((current) => (page === 1 ? result.value.items : [...current, ...result.value.items]));
        setMeta(result.value.meta);
        setLoading(false);
      } catch (caught) {
        setError(toCopy(caught));
        setLoading(false);
      }
    },
    [lane, me, toCopy],
  );

  useEffect(() => {
    void load(1);
  }, [load]);

  const submitRef = (event: FormEvent) => {
    event.preventDefault();
    const slug = parseChannelRef(ref);
    if (slug === null) {
      setRefError('Enter a channel link like are.na/someone/channel-name, or just the channel slug.');
      return;
    }
    setRefError(null);
    onOpenChannel(slug, slug);
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <form onSubmit={submitRef} className="space-y-1">
          <label htmlFor="arena-channel-ref" className="text-[11px] text-ui-text-muted block">Open channel URL or slug</label>
          <div className="flex gap-2">
            <input
              id="arena-channel-ref"
              value={ref}
              onChange={(event) => setRef(event.target.value)}
              placeholder="are.na/someone/textural-gifs"
              spellCheck={false}
              aria-invalid={refError !== null}
              aria-describedby={refError ? 'arena-channel-ref-error' : undefined}
              className={FIELD_CLASS}
            />
            <button type="submit" disabled={!ref.trim()} className={SECONDARY_BUTTON}>Open</button>
          </div>
          {refError && <p id="arena-channel-ref-error" className="text-[10px] text-red-400">{refError}</p>}
        </form>
        {/* Search is Premium-only; free accounts get a 403, so it is hidden rather than offered. */}
        {canSearch && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (query.trim()) onSearch(query.trim());
            }}
            className="space-y-1"
          >
            <label htmlFor="arena-search" className="text-[11px] text-ui-text-muted block">Search Are.na images</label>
            <div className="flex gap-2">
              <input id="arena-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="textures, skies…" className={FIELD_CLASS} />
              <button type="submit" disabled={!query.trim()} className={SECONDARY_BUTTON} aria-label="Search">
                <Search className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        )}
      </div>

      <section aria-labelledby="arena-my-channels" className="space-y-2">
        <h4 id="arena-my-channels" className="text-xs font-semibold text-ui-text-muted uppercase tracking-wider">My channels</h4>
        {error && <ErrorNote error={error} onRetry={() => void load(channels.length === 0 ? 1 : meta?.nextPage ?? 1)} />}
        {channels.length === 0 && loading && <p className="text-xs text-ui-text-subtle">Loading channels…</p>}
        {channels.length === 0 && !loading && !error && meta && <p className="text-xs text-ui-text-subtle">This account has no channels yet.</p>}
        <div className={TILE_GRID} onKeyDown={onGridArrowKey}>
          {channels.map((channel) => (
            <ChannelTile key={channel.id} channel={channel} onOpen={() => onOpenChannel(channel.slug, channel.title || channel.slug)} />
          ))}
        </div>
        <LoadMore meta={meta} loading={loading && channels.length > 0} onLoad={() => meta?.nextPage && void load(meta.nextPage)} label="Load more channels" />
      </section>
    </div>
  );
}

// --------------------------------------------------------------- entries

/** Grid of contents with selection; shared by the channel and search views. */
function EntryGrid({ entries, channelSlug, previews, selection, onOpenChannel }: {
  entries: ArenaContentEntry[];
  channelSlug: string;
  previews: boolean;
  selection: SelectionApi;
  onOpenChannel?: (slug: string, title: string) => void;
}) {
  const selectable = useMemo(
    () => entries.flatMap((entry) => (entry.kind === 'image' && isArenaBlockImportable(entry.block) ? [entry.block] : [])),
    [entries],
  );
  const ordered = useMemo(() => selectable.map(arenaSelectionKey), [selectable]);
  const byKey = useMemo(() => new Map(selectable.map((block) => [arenaSelectionKey(block), block])), [selectable]);

  const latest = useRef(selection);
  useLayoutEffect(() => { latest.current = selection; }, [selection]);
  const toggle = useCallback((block: ArenaImageBlock, shift: boolean) => {
    const selection = latest.current;
    const keys = new Set(selection.selected.keys());
    const change = applySelectionClick(keys, selection.anchor, ordered, arenaSelectionKey(block), shift);
    selection.apply({
      add: change.add.flatMap((key) => {
        const found = byKey.get(key);
        return found ? [{ block: found, channelSlug }] : [];
      }),
      remove: change.remove,
      anchor: change.anchor,
    });
  }, [ordered, byKey, channelSlug]);

  return (
    <div className={TILE_GRID} onKeyDown={onGridArrowKey}>
      {entries.map((entry, index) => {
        if (entry.kind === 'channel') {
          return onOpenChannel ? (
            <ChannelTile key={`c-${entry.channel.id}`} channel={entry.channel} variant="tile" onOpen={() => onOpenChannel(entry.channel.slug, entry.channel.title || entry.channel.slug)} />
          ) : (
            <UnsupportedTile key={`c-${entry.channel.id}`} title={entry.channel.title} reason="Channel" />
          );
        }
        if (entry.kind === 'unsupported') {
          return (
            <UnsupportedTile
              key={`u-${entry.id ?? index}`}
              title={entry.title?.trim() || (entry.id !== null ? `${entry.blockType} ${entry.id}` : entry.blockType)}
              reason={unsupportedReasonCopy(entry.reason, entry.blockType)}
            />
          );
        }
        const key = arenaSelectionKey(entry.block);
        return (
          <ImageTile
            key={`b-${key}`}
            block={entry.block}
            selected={selection.selected.has(key)}
            disabledReason={isArenaBlockImportable(entry.block) ? null : blockStateCopy(entry.block.state)}
            previews={previews}
            onToggle={toggle}
          />
        );
      })}
    </div>
  );
}

// --------------------------------------------------------------- channel

type SelectAllState =
  | { kind: 'idle' }
  | { kind: 'confirm' }
  | { kind: 'running'; progress: SelectAllProgress | null }
  | { kind: 'done'; added: number; already: number; skipped: number };

function ChannelView({ slug, onOpenChannel, onLoaded, selection }: {
  slug: string;
  onOpenChannel: (slug: string, title: string) => void;
  onLoaded: (channel: ArenaChannel) => void;
  selection: SelectionApi;
}) {
  const lane = useLatestLane();
  const toCopy = useBrowseErrors();
  const [channel, setChannel] = useState<ArenaChannel | null>(null);
  const [entries, setEntries] = useState<ArenaContentEntry[]>([]);
  const [meta, setMeta] = useState<ArenaPageMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ErrorCopy | null>(null);
  const [previews, setPreviews] = useState(false);
  const [selectAll, setSelectAll] = useState<SelectAllState>({ kind: 'idle' });
  const [selectAllError, setSelectAllError] = useState<ErrorCopy | null>(null);
  const selectAllController = useRef<AbortController | null>(null);
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => {
    onLoadedRef.current = onLoaded;
  }, [onLoaded]);

  useEffect(() => () => selectAllController.current?.abort(), []);

  const loadFirst = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await lane.run(async (signal) => {
        const [info, page] = await Promise.all([
          arena.getChannel(slug, { signal }),
          arena.listChannelContents(slug, 1, PAGE_SIZE, { signal }),
        ]);
        return { info, page };
      });
      if (!('value' in result)) return;
      setChannel(result.value.info);
      setEntries(result.value.page.items);
      setMeta(result.value.page.meta);
      setLoading(false);
      onLoadedRef.current(result.value.info);
    } catch (caught) {
      setError(toCopy(caught));
      setLoading(false);
    }
  }, [lane, slug, toCopy]);

  const loadMore = async () => {
    if (!meta?.nextPage) return;
    const page = meta.nextPage;
    setLoading(true);
    setError(null);
    try {
      const result = await lane.run((signal) => arena.listChannelContents(slug, page, PAGE_SIZE, { signal }));
      if (!('value' in result)) return;
      setEntries((current) => [...current, ...result.value.items]);
      setMeta(result.value.meta);
      setLoading(false);
    } catch (caught) {
      setError(toCopy(caught));
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadFirst();
  }, [loadFirst]);

  const runSelectAll = async () => {
    selectAllController.current?.abort();
    const controller = new AbortController();
    selectAllController.current = controller;
    setSelectAllError(null);
    setSelectAll({ kind: 'running', progress: null });
    try {
      const result = await collectChannelImages({
        listPage: (page, signal) => arena.listChannelContents(slug, page, SELECT_ALL_PER_PAGE, { signal }),
        signal: controller.signal,
        onProgress: (progress) => {
          if (!controller.signal.aborted) setSelectAll({ kind: 'running', progress });
        },
      });
      if (controller.signal.aborted) return;
      const already = result.blocks.filter((block) => selection.selected.has(arenaSelectionKey(block))).length;
      selection.apply({ add: result.blocks.map((block) => ({ block, channelSlug: channel?.slug ?? slug })), remove: [] });
      setSelectAll({ kind: 'done', added: result.blocks.length - already, already, skipped: result.skipped });
    } catch (caught) {
      if (controller.signal.aborted) {
        setSelectAll({ kind: 'idle' });
        return;
      }
      setSelectAllError(toCopy(caught));
      setSelectAll({ kind: 'idle' });
    } finally {
      if (selectAllController.current === controller) selectAllController.current = null;
    }
  };

  const cancelSelectAll = () => {
    selectAllController.current?.abort();
    selectAllController.current = null;
    setSelectAll({ kind: 'idle' });
  };

  const hasHeavyThumbs = entries.some((entry) => entry.kind === 'image' && arenaThumbnailKind(entry.block.thumbUrl) !== 'light');
  const blockCount = channel?.counts.blocks ?? 0;

  return (
    <div className="space-y-3">
      {channel && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h4 className="truncate text-sm font-semibold text-ui-text">{channel.title || channel.slug}</h4>
              <VisibilityBadge visibility={channel.visibility} />
            </div>
            <div className="text-[10px] text-ui-text-subtle">{channelCountLabel(channel)}</div>
          </div>
          <div className="flex items-center gap-3">
            {hasHeavyThumbs && (
              <label className="flex items-center gap-2 text-[11px] text-ui-text-muted" title="This channel's thumbnails are full-size originals (often several MB each)">
                <Toggle checked={previews} onChange={setPreviews} title="Load stills for this channel" />
                Load stills
              </label>
            )}
            {blockCount > 0 && selectAll.kind !== 'running' && (
              <button
                type="button"
                onClick={() => (blockCount > SELECT_ALL_WARN_THRESHOLD ? setSelectAll({ kind: 'confirm' }) : void runSelectAll())}
                className={SECONDARY_BUTTON}
              >
                <SquareCheck className="w-3.5 h-3.5" />
                Select all on channel
              </button>
            )}
          </div>
        </div>
      )}

      {hasHeavyThumbs && (
        <p className="text-[10px] text-ui-text-subtle">
          Hover or focus to animate one tile. Load stills may download full GIFs for visible tiles.
        </p>
      )}

      {selectAll.kind === 'confirm' && (
        <div role="alertdialog" aria-labelledby="select-all-warning" className="rounded-lg border border-amber-700/60 bg-amber-950/30 px-3 py-2 space-y-2">
          <p id="select-all-warning" className="text-[11px] text-amber-200">
            This channel has {pluralize(blockCount, 'block')}. Selecting them all reads every page from Are.na (paced to stay under the rate limit), and importing them can download a lot of data. Are.na asks that it not be used for bulk harvesting.
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={() => void runSelectAll()} className={SECONDARY_BUTTON}>Select all {blockCount.toLocaleString()}</button>
            <button type="button" onClick={() => setSelectAll({ kind: 'idle' })} className={SECONDARY_BUTTON}>Cancel</button>
          </div>
        </div>
      )}

      {selectAll.kind === 'running' && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-lg border border-ui-border bg-ui-canvas/60 px-3 py-2 text-[11px] text-ui-text-muted">
          <span className="flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            {selectAll.progress
              ? selectAll.progress.waitingMs !== null
                ? `Pausing ${Math.ceil(selectAll.progress.waitingMs / 1000)}s for Are.na’s rate limit · ${pluralize(selectAll.progress.collected, 'image')} so far`
                : `Reading page ${selectAll.progress.pagesRead + 1}${selectAll.progress.totalPages ? ` of ${selectAll.progress.totalPages}` : ''} · ${pluralize(selectAll.progress.collected, 'image')} so far`
              : 'Starting…'}
          </span>
          <button type="button" onClick={cancelSelectAll} className={SECONDARY_BUTTON}>
            <X className="w-3.5 h-3.5" />
            Cancel
          </button>
        </div>
      )}

      {selectAll.kind === 'done' && (
        <p role="status" className="text-[11px] text-ui-text-muted">
          Selected {pluralize(selectAll.added, 'image')}
          {selectAll.already > 0 && ` (${selectAll.already} already selected)`}
          {selectAll.skipped > 0 && ` · ${pluralize(selectAll.skipped, 'entry', 'entries')} skipped (not importable images)`}
        </p>
      )}

      {selectAllError && <ErrorNote error={selectAllError} />}
      {error && <ErrorNote error={error} onRetry={() => void (channel ? loadMore() : loadFirst())} />}
      {!channel && loading && <p className="text-xs text-ui-text-subtle">Loading channel…</p>}
      {channel && entries.length === 0 && !loading && !error && <p className="text-xs text-ui-text-subtle">This channel is empty.</p>}

      <EntryGrid entries={entries} channelSlug={channel?.slug ?? slug} previews={previews} selection={selection} onOpenChannel={onOpenChannel} />
      <LoadMore meta={meta} loading={loading && entries.length > 0} onLoad={() => void loadMore()} label="Load more" />
    </div>
  );
}

// ---------------------------------------------------------------- search

function SearchView({ me, query, selection }: { me: ArenaMe; query: string; selection: SelectionApi }) {
  const lane = useLatestLane();
  const toCopy = useBrowseErrors();
  const [entries, setEntries] = useState<ArenaContentEntry[]>([]);
  const [meta, setMeta] = useState<ArenaPageMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ErrorCopy | null>(null);
  const [previews, setPreviews] = useState(false);

  const load = useCallback(
    async (page: number) => {
      setLoading(true);
      setError(null);
      try {
        const result = await lane.run((signal) => arena.searchImages(me, query, page, { signal, per: PAGE_SIZE }));
        if (!('value' in result)) return;
        setEntries((current) => (page === 1 ? result.value.items : [...current, ...result.value.items]));
        setMeta(result.value.meta);
        setLoading(false);
      } catch (caught) {
        setError(toCopy(caught));
        setLoading(false);
      }
    },
    [lane, me, query, toCopy],
  );

  useEffect(() => {
    void load(1);
  }, [load]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-end">
        <label className="flex items-center gap-2 text-[11px] text-ui-text-muted">
          <Toggle checked={previews} onChange={setPreviews} title="Load stills for visible results (may download full GIFs)" />
          Load stills
        </label>
      </div>
      {error && <ErrorNote error={error} onRetry={() => void load(meta?.nextPage ?? 1)} />}
      {entries.length === 0 && loading && <p className="text-xs text-ui-text-subtle">Searching…</p>}
      {entries.length === 0 && !loading && !error && meta && <p className="text-xs text-ui-text-subtle">No images found.</p>}
      <EntryGrid entries={entries} channelSlug="" previews={previews} selection={selection} />
      <LoadMore meta={meta} loading={loading && entries.length > 0} onLoad={() => meta?.nextPage && void load(meta.nextPage)} label="More results" />
    </div>
  );
}
