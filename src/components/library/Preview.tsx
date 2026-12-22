import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PREVIEW_DWELL_MS } from '../../lib/arenaBrowse';
import { createPreviewQueue } from '../../lib/previewQueue';
import { browseCache } from '../../lib/browseCache';
import { loadPreview, lookupPreview, type PreviewLookup, type PreviewSource } from '../../lib/previewImage';

let stopPrevious: (() => void) | undefined;

function useAnimationSlot(ref: React.RefObject<HTMLSpanElement | null>) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const node = ref.current?.closest('li, button') ?? ref.current;
    if (!node) return;
    let timer: number;
    const stop = () => {
      window.clearTimeout(timer);
      setActive(false);
      if (stopPrevious === stop) stopPrevious = undefined;
    };
    const start = () => {
      stopPrevious?.();
      stopPrevious = stop;
      timer = window.setTimeout(() => setActive(true), PREVIEW_DWELL_MS);
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(':focus-visible')) start();
    };
    node.addEventListener('pointerenter', start);
    node.addEventListener('pointerleave', stop);
    node.addEventListener('focusin', focus);
    node.addEventListener('focusout', stop);
    if (node.matches(':hover, :focus-visible, :has(:focus-visible)')) start();
    return () => {
      stop();
      node.removeEventListener('pointerenter', start);
      node.removeEventListener('pointerleave', stop);
      node.removeEventListener('focusin', focus);
      node.removeEventListener('focusout', stop);
    };
  }, [ref]);
  return active;
}

// A new blob URL per still leaves detached image loaders in Chromium during
// long scroll sessions. Transfer small decoded stills directly to a canvas.
const paint = createPreviewQueue<void>(4);
let paintId = 0;

function StillImage({ blob }: { blob: Blob }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const canvas = ref.current!;
    const controller = new AbortController();
    const { signal } = controller;
    paint(String(++paintId), signal, false, async (jobSignal) => {
      const bitmap = await createImageBitmap(blob);
      try {
        if (jobSignal.aborted) return;
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Cannot display thumbnail.');
        context.drawImage(bitmap, 0, 0);
      } finally {
        bitmap.close();
      }
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      canvas.width = canvas.height = 0;
    };
  }, [blob]);
  return failed ? <span className="text-[9px] text-ui-text-subtle">No preview</span>
    : <canvas ref={ref} width={0} height={0} aria-hidden="true" className="size-full object-cover" />;
}

function BlobImage({ blob }: { blob: Blob }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const img = ref.current!;
    let url: string | undefined;
    let disposed = false;
    // StrictMode replays mount effects before WebKit starts loading a URL.
    queueMicrotask(() => {
      if (disposed) return;
      url = URL.createObjectURL(blob);
      img.src = url;
    });
    return () => {
      disposed = true;
      if (!url) return;
      img.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [blob]);
  return <img ref={ref} alt="" draggable={false} className="size-full object-cover" />;
}

export default function Preview({ source, automatic, children }: {
  source: PreviewSource;
  automatic: boolean;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [still, setStill] = useState<Blob>();
  const hasSlot = useAnimationSlot(ref);
  const active = hasSlot && (typeof source === 'string' || source.original.contentType === 'image/gif'
    || source.original.contentType === 'image/webp' || !still);
  const [animation, setAnimation] = useState<Blob>();
  const [failed, setFailed] = useState(false);
  const [lookup, setLookup] = useState<PreviewLookup>();
  const paused = browseCache.useStatus((s) => s.paused);

  useEffect(() => {
    let cancelled = false;
    lookupPreview(source).then((result) => {
      if (cancelled) return;
      setStill(result.still);
      setLookup(result);
    }, () => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [source]);

  const latestStill = useRef<Blob>(undefined);
  useEffect(() => { latestStill.current = still; }, [still]);

  // Separate consumers let a dwell promote an existing queued still without
  // aborting its download. The inactive tile never retains the original.
  useEffect(() => {
    if (!lookup || paused || !automatic || still) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      loadPreview(source, lookup, signal, false).then(
        (result) => { if (!signal.aborted) setStill(result.still); },
        () => { if (!signal.aborted) setFailed(true); },
      );
    }, 80);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [automatic, source, lookup, still, paused]);

  useEffect(() => {
    if (!lookup || paused || !active) return;
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    loadPreview(source, { ...lookup, still: latestStill.current }, signal, true).then(
      (result) => {
        if (signal.aborted) return;
        setAnimation(result.original);
        setStill(result.still);
      },
      () => { if (!signal.aborted) setFailed(true); },
    );
    return () => {
      controller.abort();
      setAnimation(undefined);
    };
  }, [active, source, lookup, paused]);

  return (
    <span ref={ref} className="flex size-full items-center justify-center">
      {active && animation ? <BlobImage blob={animation} />
        : still ? <StillImage blob={still} />
        : failed ? <span className="text-[9px] text-ui-text-subtle">No preview</span>
        : children}
    </span>
  );
}
