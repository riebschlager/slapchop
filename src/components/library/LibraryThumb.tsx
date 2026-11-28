import { useEffect, useRef, useState, type RefObject } from 'react';
import { Library } from 'lucide-react';
import { cn } from '../../lib/utils';
import { assetRepository } from '../../lib/assetRepository';

export interface LibraryThumbProps {
  /** Content hash in the asset repository; null shows a placeholder icon. */
  hash: string | null;
  /** Scroll container to observe against; the viewport when omitted. */
  root?: RefObject<Element | null>;
  /** How far outside `root` a thumbnail starts loading. */
  rootMargin?: string;
  /** Size and shape; the default is a 40px square. */
  className?: string;
}

/**
 * A cached library image read from IndexedDB only once it scrolls near view;
 * the object URL is revoked when the hash changes or the thumbnail unmounts.
 * Library GIFs are often several MB, so off-screen rows never read their blob.
 */
export default function LibraryThumb({ hash, root, rootMargin = '200px', className }: LibraryThumbProps) {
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
    }, { root: root?.current ?? null, rootMargin });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hash, root, rootMargin]);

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
    <span ref={ref} className={cn('relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded bg-black ring-1 ring-ui-border', className)}>
      {url && <img src={url} alt="" className="size-full object-cover" draggable={false} />}
      {!hash && <Library className="size-3.5 text-ui-text-subtle" aria-hidden="true" />}
      {missing && <span className="absolute inset-0 flex items-center justify-center text-[8px] text-red-300">missing</span>}
    </span>
  );
}
