import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useModalFocus } from '../../hooks/useModalFocus';

export interface ModalShellProps {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  /** Panel width and height classes; defaults to the ExportModal size. */
  className?: string;
  /** Stacking for a modal opened from another modal. */
  layer?: 'base' | 'raised';
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Replaces the default scrolling body, for modals that manage their own panes. */
  bare?: boolean;
}

/** The ExportModal shell (backdrop, panel, close button) with focus trap and restore. */
export default function ModalShell({ title, description, onClose, children, className, layer = 'base', initialFocusRef, bare = false }: ModalShellProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const onKeyDown = useModalFocus(dialogRef, onClose, initialFocusRef);

  return (
    <div
      className={cn('fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4', layer === 'raised' ? 'z-[60]' : 'z-50')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={cn(
          'bg-ui-panel border border-ui-border rounded-2xl w-full max-w-md max-h-[calc(100vh-2rem)] text-ui-text shadow-2xl relative outline-none',
          bare ? 'flex flex-col overflow-hidden' : 'overflow-y-auto p-6',
          className,
        )}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${title}`}
          className="absolute top-4 right-4 z-10 text-ui-text-muted hover:text-ui-text p-1 rounded-lg hover:bg-ui-surface transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ui-accent"
        >
          <X className="w-5 h-5" />
        </button>
        <div className={cn(bare && 'px-6 pt-6 shrink-0')}>
          <h3 id={titleId} className="text-lg font-bold text-ui-text mb-1">{title}</h3>
          {description && <p id={descriptionId} className="text-xs text-ui-text-muted mb-5">{description}</p>}
        </div>
        {children}
      </div>
    </div>
  );
}
