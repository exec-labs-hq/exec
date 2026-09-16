import { useCallback } from 'react';

import type { MutableMapRef } from '../model/contracts.js';

/** A reserved page keeps full-document scroll geometry while canvas memory follows the viewport window. */
export function PdfPageSlot({
  canvases,
  holders,
  onMounted,
  pageNumber,
  reserved,
  texts,
}: {
  canvases: MutableMapRef<HTMLCanvasElement>;
  holders: MutableMapRef<HTMLElement>;
  onMounted: () => void;
  pageNumber: number;
  reserved: { width: number; height: number } | null;
  texts: MutableMapRef<HTMLDivElement>;
}): React.JSX.Element {
  const attachCanvas = useCallback((canvas: HTMLCanvasElement | null) => {
    if (canvas) {
      canvases.current.set(pageNumber, canvas);
      onMounted();
    } else canvases.current.delete(pageNumber);
  }, [pageNumber, canvases, onMounted]);
  const attachHolder = useCallback((element: HTMLDivElement | null) => {
    if (element) {
      holders.current.set(pageNumber, element);
      onMounted();
    } else holders.current.delete(pageNumber);
  }, [pageNumber, holders, onMounted]);
  const attachText = useCallback((element: HTMLDivElement | null) => {
    if (element) texts.current.set(pageNumber, element);
    else texts.current.delete(pageNumber);
  }, [pageNumber, texts]);

  return (
    <div
      ref={attachHolder}
      className="relative rounded-sm bg-background shadow-panel"
      data-page={pageNumber}
      style={reserved ? { width: reserved.width, height: reserved.height } : undefined}
    >
      <canvas
        ref={attachCanvas}
        className="block rounded-sm"
        aria-hidden
        width={0}
        height={0}
        style={reserved ? { width: reserved.width, height: reserved.height } : undefined}
      />
      <div ref={attachText} className="pdf-text-layer" role="region" aria-label={`Page ${pageNumber}`} />
    </div>
  );
}
