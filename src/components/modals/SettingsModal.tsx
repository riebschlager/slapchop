import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, Eye, EyeOff, Loader2, Unplug } from 'lucide-react';
import { cn } from '../../lib/utils';
import { SHOW_SETTINGS_EVENT } from '../../lib/appEvents';
import { useArenaConnection } from '../../lib/arenaConnection';
import { isNative } from '../../lib/native';
import { browseCache, MIB } from '../../lib/browseCache';
import { formatBytes } from '../../lib/libraryCopy';
import Select from '../controls/Select';
import Toggle from '../controls/Toggle';
import ModalShell from './ModalShell';

const TOKEN_SETTINGS_URL = 'https://www.are.na/settings/personal-access-tokens';

const FIELD_CLASS = 'w-full bg-ui-canvas border border-ui-border-strong rounded-lg px-3 py-1.5 text-xs text-ui-text outline-none focus:ring-2 focus:ring-ui-accent disabled:opacity-60';
const PRIMARY_BUTTON = 'flex items-center gap-2 px-4 py-1.5 bg-ui-accent hover:bg-ui-accent-hover disabled:opacity-50 disabled:cursor-not-allowed text-ui-accent-contrast font-semibold rounded-lg text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent focus-visible:ring-offset-2 focus-visible:ring-offset-ui-panel';
const SECONDARY_BUTTON = 'flex items-center gap-1.5 px-3 py-1.5 bg-ui-surface hover:bg-ui-surface-raised text-ui-text-muted hover:text-ui-text rounded-lg text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent';

/** Global settings. Opens on `slapchop:show-settings` (header button, app menu, Library). */
export default function SettingsModal() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(SHOW_SETTINGS_EVENT, show);
    return () => window.removeEventListener(SHOW_SETTINGS_EVENT, show);
  }, []);

  if (!open) return null;
  return (
    // Raised so it can open on top of the Library modal.
    <ModalShell title="Settings" description="Integrations and preferences for this device." onClose={() => setOpen(false)} layer="raised" className="max-w-lg">
      <section aria-labelledby="settings-integrations" className="space-y-3">
        <h4 id="settings-integrations" className="text-xs font-semibold text-ui-text-muted uppercase tracking-wider">Integrations</h4>
        {/* One card per provider; a GIPHY card can sit beside this later. */}
        <ArenaSettingsCard />
        <BrowsingSettings />
      </section>
    </ModalShell>
  );
}

function ArenaSettingsCard() {
  const { status, me, error, remember, connect, restore, setRemember, forget } = useArenaConnection();
  const [draft, setDraft] = useState('');
  const [reveal, setReveal] = useState(false);
  const [rememberChoice, setRememberChoice] = useState(remember);
  const tokenId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const connected = status === 'connected' && me !== null;
  const checking = status === 'checking';

  useEffect(() => {
    void restore();
  }, [restore]);

  useEffect(() => {
    setRememberChoice(remember);
  }, [remember]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim() || checking) return;
    const ok = await connect(draft, rememberChoice);
    // The field is cleared once accepted so the token is never shown again.
    if (ok) {
      setDraft('');
      setReveal(false);
    }
    // The submit button is disabled while checking; keep focus in the card.
    inputRef.current?.focus();
  };

  const onRememberChange = (value: boolean) => {
    setRememberChoice(value);
    if (connected) setRemember(value);
  };

  return (
    <div className="rounded-xl border border-ui-border bg-ui-canvas/50 p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-ui-text">Are.na</div>
          <p className="text-[11px] text-ui-text-subtle mt-0.5">
            Slapchop only reads from Are.na. Previewing can store private images on this device. See Browsing cache below.
          </p>
        </div>
        <StatusPill status={status} slug={me?.slug ?? null} tier={me?.tier ?? null} />
      </div>

      <form onSubmit={submit} className="space-y-3" autoComplete="off">
        <div>
          <label htmlFor={tokenId} className="text-[11px] text-ui-text-muted mb-1 block">
            {connected ? 'Replace personal access token' : 'Personal access token'}
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input
                ref={inputRef}
                id={tokenId}
                type={reveal ? 'text' : 'password'}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={connected ? 'Paste a new token' : 'Paste your token'}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                data-1p-ignore
                data-lpignore="true"
                disabled={checking}
                className={cn(FIELD_CLASS, 'pr-8 font-mono')}
              />
              <button
                type="button"
                onClick={() => setReveal((value) => !value)}
                aria-label={reveal ? 'Hide token' : 'Show token'}
                aria-pressed={reveal}
                className="absolute right-1 top-1/2 -translate-y-1/2 p-1 rounded text-ui-text-subtle hover:text-ui-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
              >
                {reveal ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <button type="submit" disabled={!draft.trim() || checking} className={PRIMARY_BUTTON}>
              {checking && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {connected ? 'Replace' : 'Connect'}
            </button>
          </div>
          <a
            href={TOKEN_SETTINGS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-ui-text-subtle hover:text-ui-text underline-offset-2 hover:underline rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
          >
            Create a token in Are.na settings
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        <div className="flex items-start gap-2.5">
          <Toggle checked={rememberChoice} onChange={onRememberChange} title="Remember the token on this device" className="mt-0.5" />
          <div>
            <div className="text-xs text-ui-text">Remember on this device</div>
            <p className="text-[10px] text-ui-text-subtle leading-relaxed">
              {isNative()
                ? 'Saves the token in Slapchop’s own web storage on this Mac (not the Keychain), where any script running in the app can read it.'
                : 'Saves the token in this app’s local storage, where any script running on the same origin can read it.'}
              {' '}Leave this off to keep the token in memory until Slapchop closes.
            </p>
          </div>
        </div>
      </form>

      {error && (
        <div role="alert" className="rounded-lg border border-red-900/60 bg-red-950/30 px-3 py-2">
          <div className="text-xs font-semibold text-red-300">{error.title}</div>
          <div className="text-[11px] text-red-300/80">{error.detail}</div>
        </div>
      )}

      {(connected || status === 'error') && (
        <div className="flex justify-end">
          <button type="button" onClick={forget} className={SECONDARY_BUTTON}>
            <Unplug className="w-3.5 h-3.5" />
            Forget token
          </button>
        </div>
      )}
    </div>
  );
}

function StatusPill({ status, slug, tier }: { status: string; slug: string | null; tier: string | null }) {
  const label = status === 'connected' && slug !== null ? `@${slug} · ${tier}` : status === 'checking' ? 'Checking…' : 'Not connected';
  return (
    <span
      role="status"
      className={cn(
        'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-mono',
        status === 'connected' ? 'bg-ui-accent/15 text-ui-accent' : 'bg-ui-surface text-ui-text-subtle',
      )}
    >
      {label}
    </span>
  );
}

function BrowsingSettings() {
  const { limits, usage, unavailable } = browseCache.useStatus();
  useEffect(() => { void browseCache.refresh(); }, []);
  return (
    <div className="space-y-3 rounded-xl border border-ui-border bg-ui-canvas/50 p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-ui-text">Browsing cache</h4>
        <button type="button" className={SECONDARY_BUTTON} onClick={() => void browseCache.clear()}>
          Clear browsing cache
        </button>
      </div>
      <p className="text-[11px] text-ui-text-subtle">
        Stills and recent GIFs can include private channels. They stay on this device between sessions.
        Clearing the cache leaves saved folders intact.
      </p>
      <label className="flex items-center gap-2 text-xs text-ui-text">
        <Toggle title="Keep recent GIFs on this device" checked={limits.keepOriginals}
          onChange={(keepOriginals) => void browseCache.configure({ keepOriginals })} />
        Keep recent GIFs on this device
      </label>
      <div className="grid grid-cols-2 gap-3">
        {(['still', 'original'] as const).map((kind) => (
          <Select key={kind}
            label={`${kind === 'still' ? 'Stills' : 'GIFs'} · ${formatBytes(usage[kind])} used`}
            value={String(limits[kind] / MIB)}
            options={(kind === 'still' ? [10, 25, 50, 100] : [64, 128, 256, 512, 1024]).map((n) => ({
              value: String(n), label: `${n} MiB limit`,
            }))}
            onChange={(value) => void browseCache.configure({ [kind]: Number(value) * MIB })}
          />
        ))}
      </div>
      {unavailable && <p role="alert" className="text-[11px] text-red-300">Cache storage unavailable. Changes couldn’t be confirmed. Check available space and site storage permissions.</p>}
    </div>
  );
}
