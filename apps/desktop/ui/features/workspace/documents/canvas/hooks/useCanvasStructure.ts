import { useCallback, useEffect } from 'react';
import { deriveStructure, headingAt } from '../structure/model.js';
import { HEADING_SCROLL_OFFSET } from '../model/constants.js';
import type { UseCanvasOptions } from '../model/contracts.js';
import type { CanvasRuntimeRefs } from '../model/refs.js';
import { scrollParentOf } from '../runtime/scrolling.js';

/** Publishes the document outline and the heading beneath the shared page scroll position. */
export function useCanvasStructure(
  refs: CanvasRuntimeRefs,
  onActiveHeadingChange: UseCanvasOptions['onActiveHeadingChange'],
) {
  const publishStructure = useCallback((): void => {
    const view = refs.viewRef.current;
    if (!view) return;
    refs.structureRef.current = deriveStructure(view.state);
    refs.onStructureChangeRef.current?.(refs.structureRef.current);
  }, [refs]);

  const publishActiveHeading = useCallback((): void => {
    if (refs.spyFrameRef.current) return;
    refs.spyFrameRef.current = window.requestAnimationFrame(() => {
      refs.spyFrameRef.current = 0;
      const view = refs.viewRef.current;
      const listener = refs.onActiveHeadingChangeRef.current;
      if (!view || !listener) return;
      const scroller = scrollParentOf(view.dom);
      const top = scroller.getBoundingClientRect().top + HEADING_SCROLL_OFFSET;
      const position = view.posAtCoords({ x: view.dom.getBoundingClientRect().left + 8, y: top }, false);
      const address = headingAt(refs.structureRef.current, position ?? 0)?.address ?? null;
      if (address === refs.activeHeadingRef.current) return;
      refs.activeHeadingRef.current = address;
      listener(address);
    });
  }, [refs]);

  useEffect(() => {
    const view = refs.viewRef.current;
    if (!view || !onActiveHeadingChange) return;
    const scroller = scrollParentOf(view.dom);
    const onScroll = (): void => publishActiveHeading();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [onActiveHeadingChange, publishActiveHeading, refs]);

  return { publishActiveHeading, publishStructure };
}
