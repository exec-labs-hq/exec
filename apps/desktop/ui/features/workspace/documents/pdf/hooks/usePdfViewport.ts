import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { pageWindow } from '../model/lifecycle.js';
import { resolveScale } from '../model/zoom.js';
import type { PdfSession } from '../runtime/PdfSession.js';
import type {
  MutableMapRef,
  PdfPageBox,
  PdfViewState,
  PdfZoomMode,
} from '../model/contracts.js';

/** Measures the PDF viewport, reserves every page, and bounds painted pages to the visible window. */
export function usePdfViewport({
  canvasRefs,
  holderRefs,
  pageBox,
  pageSizes,
  setPageSizes,
  sessionRef,
  state,
  textRefs,
  zoomMode,
}: {
  canvasRefs: MutableMapRef<HTMLCanvasElement>;
  holderRefs: MutableMapRef<HTMLElement>;
  pageBox: PdfPageBox | null;
  pageSizes: Map<number, PdfPageBox>;
  setPageSizes: Dispatch<SetStateAction<Map<number, PdfPageBox>>>;
  sessionRef: { current: PdfSession | null };
  state: PdfViewState;
  textRefs: MutableMapRef<HTMLDivElement>;
  zoomMode: PdfZoomMode;
}) {
  const [visible, setVisible] = useState({ first: 1, last: 1 });
  const [viewportBox, setViewportBox] = useState({ width: 0, height: 0 });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageCount = state.phase === 'ready' ? state.pageCount : 0;

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setViewportBox((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [state.phase]);

  const scale = useMemo(
    () => resolveScale(zoomMode, pageBox ?? { width: 0, height: 0 }, viewportBox),
    [zoomMode, pageBox, viewportBox],
  );
  const window_ = useMemo(
    () => (pageCount > 0 ? pageWindow(visible, pageCount) : []),
    [visible, pageCount],
  );
  const reserve = useCallback((pageNumber: number) => {
    const box = pageSizes.get(pageNumber) ?? pageBox;
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return { width: Math.round(box.width * scale), height: Math.round(box.height * scale) };
  }, [pageSizes, pageBox, scale]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || window_.length === 0) return;
    const generation = session.invalidate();
    for (const pageNumber of window_) {
      const canvas = canvasRefs.current.get(pageNumber);
      if (canvas) void session.render(pageNumber, canvas, scale, generation);
      const text = textRefs.current.get(pageNumber);
      if (text) void session.renderText(pageNumber, text, scale, generation);
      void session.pageSize(pageNumber).then((size) => {
        if (!size || !session.isCurrent(generation)) return;
        setPageSizes((previous) => {
          const known = previous.get(pageNumber);
          if (known && known.width === size.width && known.height === size.height) return previous;
          const next = new Map(previous);
          next.set(pageNumber, size);
          return next;
        });
      });
    }
    session.trimTo(window_);
  }, [window_, scale]);

  const measure = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller || pageCount === 0) return;
    const viewTop = scroller.scrollTop;
    const viewBottom = viewTop + scroller.clientHeight;
    let first = pageCount;
    let last = 1;
    for (const [pageNumber, holder] of holderRefs.current) {
      const top = holder.offsetTop;
      const bottom = top + holder.offsetHeight;
      if (bottom < viewTop || top > viewBottom) continue;
      first = Math.min(first, pageNumber);
      last = Math.max(last, pageNumber);
    }
    if (first > last) return;
    setVisible((previous) =>
      previous.first === first && previous.last === last ? previous : { first, last },
    );
  }, [pageCount, holderRefs]);

  useEffect(() => { measure(); }, [measure, scale, pageSizes, pageBox]);

  const goToPage = useCallback((pageNumber: number) => {
    const holder = holderRefs.current.get(pageNumber);
    const scroller = scrollRef.current;
    if (!holder || !scroller) return;
    scroller.scrollTo({ top: Math.max(0, holder.offsetTop - 16), behavior: 'smooth' });
  }, [holderRefs]);

  return { goToPage, measure, reserve, scale, scrollRef, visible, window_ };
}
