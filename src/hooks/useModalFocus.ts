import { useCallback, useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

// Open dialogs, innermost last, so only the topmost reacts to keys that
// arrive while focus has fallen out of every dialog (for example to <body>
// after the focused button became disabled).
const openDialogs: HTMLElement[] = [];

function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
}

/**
 * Focus management for a modal dialog: moves focus in on mount, keeps Tab
 * inside the dialog, closes on Escape, and restores focus to whatever opened
 * it on unmount. Returns the dialog's onKeyDown handler.
 *
 * Key events from inside the dialog are stopped at `document`, so app-wide
 * shortcuts on `window` (undo on ⌘Z, canvas Escape handlers) don't act on the
 * document behind it, while document-level listeners inside the dialog (the
 * dnd-kit keyboard sensor) still receive them. A child that handles Escape
 * itself (a menu closing, a drag cancelling) calls preventDefault to keep the
 * dialog open.
 */
export function useModalFocus(
  dialogRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
): (event: KeyboardEvent<HTMLElement>) => void {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const target = initialFocusRef?.current ?? focusableIn(dialog)[0] ?? dialog;
    target.focus();
    openDialogs.push(dialog);

    const onDocumentKey = (event: globalThis.KeyboardEvent) => {
      const inside = event.target instanceof Node && dialog.contains(event.target);
      if (!inside && openDialogs[openDialogs.length - 1] !== dialog) return;
      // The app behind a modal is inert: keep keys away from window-level shortcuts.
      event.stopPropagation();
      // Inside: the React onKeyDown already ran. Default prevented: a dialog
      // (possibly one that just closed and unmounted) already handled it.
      if (inside || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        (focusableIn(dialog)[0] ?? dialog).focus();
      }
    };
    document.addEventListener('keydown', onDocumentKey);

    return () => {
      document.removeEventListener('keydown', onDocumentKey);
      const index = openDialogs.lastIndexOf(dialog);
      if (index !== -1) openDialogs.splice(index, 1);
      // Restore only if focus would otherwise be lost (still inside the
      // closing dialog or on the body), and the opener still exists.
      const active = document.activeElement;
      const lost = active === null || active === document.body || dialog.contains(active);
      if (lost && previous && previous.isConnected) previous.focus();
    };
    // Mount/unmount only: refs are stable and focus must move exactly once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape') {
        if (!event.defaultPrevented) {
          event.preventDefault();
          onCloseRef.current();
        }
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const items = focusableIn(dialog);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    },
    [dialogRef],
  );
}
