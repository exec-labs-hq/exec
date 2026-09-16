import { useLayoutEffect, useRef, useState } from 'react';

/** Measures the reader pane rather than inferring its width from the window. */
export function useDocumentPaneWidth(): {
  paneRef: React.RefObject<HTMLDivElement | null>;
  paneWidth: number;
} {
  const paneRef = useRef<HTMLDivElement>(null);
  const [paneWidth, setPaneWidth] = useState(0);

  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPaneWidth(entry.contentRect.width);
    });
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  return { paneRef, paneWidth };
}
