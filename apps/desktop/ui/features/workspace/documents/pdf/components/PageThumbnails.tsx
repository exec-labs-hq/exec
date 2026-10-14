import { useCallback, useEffect, useRef, useState } from 'react';
import type { PdfSession } from '../runtime/PdfSession.js';

const THUMBNAIL_WIDTH = 96;

export function PageThumbnails({ session, pageCount, activePage, onSelect }: {
  session: React.RefObject<PdfSession | null>;
  pageCount: number;
  activePage: number;
  onSelect: (pageNumber: number) => void;
}): React.JSX.Element {
  const railRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    railRef.current?.querySelector<HTMLElement>(`[data-thumb="${activePage}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activePage]);
  return <div ref={railRef} role="listbox" aria-label="Pages" aria-activedescendant={`thumb-${activePage}`} tabIndex={0} onKeyDown={(event) => {
    const delta = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (delta === 0) return;
    event.preventDefault();
    onSelect(Math.min(pageCount, Math.max(1, activePage + delta)));
  }} className="w-[120px] shrink-0 overflow-y-auto border-r border-border bg-background py-3 outline-none">
    <div className="flex flex-col items-center gap-3">{Array.from({ length: pageCount }, (_, index) => index + 1).map((pageNumber) => <Thumbnail key={pageNumber} session={session} pageNumber={pageNumber} selected={pageNumber === activePage} onSelect={onSelect} />)}</div>
  </div>;
}

function Thumbnail({ session, pageNumber, selected, onSelect }: {
  session: React.RefObject<PdfSession | null>;
  pageNumber: number;
  selected: boolean;
  onSelect: (pageNumber: number) => void;
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const holderRef = useRef<HTMLButtonElement>(null);
  const [painted, setPainted] = useState(false);
  const paint = useCallback(async () => {
    const active = session.current;
    const canvas = canvasRef.current;
    if (!active || !canvas || painted) return;
    if (await active.renderThumbnail(pageNumber, canvas, THUMBNAIL_WIDTH)) setPainted(true);
  }, [session, pageNumber, painted]);
  useEffect(() => {
    const holder = holderRef.current;
    if (!holder) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void paint();
    }, { root: holder.closest('[role="listbox"]'), rootMargin: '200px' });
    observer.observe(holder);
    return () => observer.disconnect();
  }, [paint]);
  return <button ref={holderRef} id={`thumb-${pageNumber}`} data-thumb={pageNumber} role="option" aria-selected={selected} aria-label={`Page ${pageNumber}`} type="button" onClick={() => onSelect(pageNumber)} className="interactive-surface flex flex-col items-center gap-1 outline-none">
    <span className={'block overflow-hidden rounded-sm border bg-background transition-colors ' + (selected ? 'border-ring' : 'border-border')}><canvas ref={canvasRef} width={THUMBNAIL_WIDTH} className="block" /></span>
    <span className={'type-micro tabular-nums ' + (selected ? 'text-foreground' : 'text-muted-foreground')}>{pageNumber}</span>
  </button>;
}
