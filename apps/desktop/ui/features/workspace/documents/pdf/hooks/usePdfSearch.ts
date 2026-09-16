import { useCallback, useEffect, useState } from 'react';

import { findInPage, stepHit, type SearchHit } from '../model/search.js';
import { clearHighlights, paintHighlights, rangesForMatch } from '../runtime/highlights.js';
import type { PdfSession } from '../runtime/PdfSession.js';

/** Searches all source pages while marking only text layers in the rendered viewport window. */
export function usePdfSearch({
  goToPage,
  onFindOpenChange,
  pageCount,
  scale,
  scrollRef,
  sessionRef,
  window_,
}: {
  goToPage: (pageNumber: number) => void;
  onFindOpenChange: (open: boolean) => void;
  pageCount: number;
  scale: number;
  scrollRef: { current: HTMLDivElement | null };
  sessionRef: { current: PdfSession | null };
  window_: readonly number[];
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [activeHit, setActiveHit] = useState(-1);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || pageCount === 0 || query.trim().length === 0) {
      setHits([]);
      setActiveHit(-1);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    void (async () => {
      const found: SearchHit[] = [];
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        if (cancelled) return;
        const page = await session.textOf(pageNumber);
        found.push(...findInPage(page.text, query, pageNumber));
      }
      if (cancelled) return;
      setHits(found);
      setActiveHit(found.length > 0 ? 0 : -1);
      setSearching(false);
      if (found[0]) goToPage(found[0].pageNumber);
    })();
    return () => { cancelled = true; };
  }, [query, pageCount, goToPage]);

  const step = useCallback((direction: 1 | -1) => {
    setActiveHit((current) => {
      const next = stepHit(current, hits.length, direction);
      const hit = hits[next];
      if (hit) goToPage(hit.pageNumber);
      return next;
    });
  }, [hits, goToPage]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || hits.length === 0) {
      clearHighlights();
      return;
    }
    let cancelled = false;
    void (async () => {
      const all: Range[] = [];
      const active: Range[] = [];
      for (const pageNumber of window_) {
        const divs = session.textDivsOf(pageNumber);
        if (!divs || divs.length === 0) continue;
        const page = await session.textOf(pageNumber);
        if (cancelled) return;
        for (const [position, hit] of hits.entries()) {
          if (hit.pageNumber !== pageNumber) continue;
          const ranges = rangesForMatch(divs, page.pieces, hit.start, hit.end);
          all.push(...ranges);
          if (position === activeHit) active.push(...ranges);
        }
      }
      if (cancelled) return;
      paintHighlights(all, active);
    })();
    return () => { cancelled = true; };
  }, [hits, activeHit, window_, scale]);

  useEffect(() => clearHighlights, []);
  const closeFind = useCallback(() => {
    onFindOpenChange(false);
    setQuery('');
    clearHighlights();
    scrollRef.current?.focus();
  }, [onFindOpenChange, scrollRef]);

  return { activeHit, closeFind, hits, query, searching, setQuery, step };
}
