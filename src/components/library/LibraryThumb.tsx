import { useRef } from 'react';
import { useVisible } from './useVisible';
import { Library } from 'lucide-react';
import { cn } from '../../lib/utils';
import Preview from './Preview';

export interface LibraryThumbProps {
  /** Content hash in the asset repository; null shows a placeholder icon. */
  hash: string | null;
  /** Size and shape; the default is a 40px square. */
  className?: string;
}

export default function LibraryThumb({ hash, className }: LibraryThumbProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const visible = useVisible(ref);

  return (
    <span ref={ref} className={cn('relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded bg-black ring-1 ring-ui-border', className)}>
      {visible && hash && <Preview key={hash} source={hash} automatic />}
      {!hash && <Library className="size-3.5 text-ui-text-subtle" aria-hidden="true" />}
    </span>
  );
}
