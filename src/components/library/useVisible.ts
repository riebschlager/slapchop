import { useEffect, useState, type RefObject } from 'react';

// The implicit viewport also clips against every scrolling ancestor, including
// the folder picker. Keep observing exits, even when a pane is hidden.
const listeners = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

export function useVisible(ref: RefObject<Element | null>) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
    });
    listeners.set(node, setVisible);
    observer.observe(node);
    return () => {
      observer?.unobserve(node);
      listeners.delete(node);
      if (!listeners.size) {
        observer?.disconnect();
        observer = undefined;
      }
    };
  }, [ref]);
  return visible;
}
