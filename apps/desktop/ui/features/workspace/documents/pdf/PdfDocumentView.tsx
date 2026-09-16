import { useEffect, useRef } from 'react';
import { FileText } from 'lucide-react';

import { LOADING_COPY, noticeCopy, sizeLabel } from '../model/messages.js';
import { DocumentFindBar } from './components/DocumentFindBar.js';
import { DocumentMessage } from './components/DocumentMessage.js';
import { DocumentPasswordPrompt } from './components/DocumentPasswordPrompt.js';
import { PageThumbnails } from './components/PageThumbnails.js';
import { PdfPageSlot } from './components/PdfPageSlot.js';
import { usePdfDocumentSession } from './hooks/usePdfDocumentSession.js';
import { usePdfSearch } from './hooks/usePdfSearch.js';
import { usePdfViewport } from './hooks/usePdfViewport.js';
import type { MutableMapRef, PdfDocumentViewProps } from './model/contracts.js';

/** Final PDF pixel/view lifecycle owner. The parent document view retains capability and path ownership. */
export function PdfDocumentView({
  findOpen,
  onFindOpenChange,
  onOpenExternally,
  onPageCount,
  onReload,
  onScaleChange,
  showThumbnails,
  source,
  url,
  zoomMode,
}: PdfDocumentViewProps): React.JSX.Element {
  const holderRefs = useRef(new Map<number, HTMLElement>()) as MutableMapRef<HTMLElement>;
  const session = usePdfDocumentSession({ holderRefs, onPageCount, sourceSize: source.size, url });
  const viewport = usePdfViewport({
    canvasRefs: session.canvasRefs,
    holderRefs,
    pageBox: session.pageBox,
    pageSizes: session.pageSizes,
    setPageSizes: session.setPageSizes,
    sessionRef: session.sessionRef,
    state: session.state,
    textRefs: session.textRefs,
    zoomMode,
  });
  const pageCount = session.state.phase === 'ready' ? session.state.pageCount : 0;
  const search = usePdfSearch({
    goToPage: viewport.goToPage,
    onFindOpenChange,
    pageCount,
    scale: viewport.scale,
    scrollRef: viewport.scrollRef,
    sessionRef: session.sessionRef,
    window_: viewport.window_,
  });
  useEffect(() => onScaleChange?.(viewport.scale), [viewport.scale, onScaleChange]);

  if (session.state.phase === 'loading') return <DocumentMessage copy={LOADING_COPY} glyph={FileText} busy />;
  if (session.state.phase === 'locked') {
    return <DocumentPasswordPrompt
      incorrect={session.state.incorrect}
      onSubmit={session.setPassword}
      onOpenExternally={onOpenExternally}
    />;
  }
  if (session.state.phase === 'notice') {
    return <DocumentMessage
      copy={noticeCopy(session.state.reason, source.format, sizeLabel(source.sizeLimit))}
      glyph={FileText}
      actionLabel="Try again"
      onAction={onReload}
    />;
  }

  return (
    <div className="relative flex h-full min-h-0">
      {showThumbnails ? <PageThumbnails
        session={session.sessionRef}
        pageCount={session.state.pageCount}
        activePage={viewport.visible.first}
        onSelect={viewport.goToPage}
      /> : null}
      <div className="relative min-w-0 flex-1">
        {findOpen ? <DocumentFindBar
          query={search.query}
          onQueryChange={search.setQuery}
          hitCount={search.hits.length}
          activeHit={search.activeHit}
          searching={search.searching}
          onStep={search.step}
          onClose={search.closeFind}
        /> : null}
        <div
          ref={viewport.scrollRef}
          onScroll={viewport.measure}
          onKeyDown={(event) => {
            const findKey = event.key === 'f' && (event.metaKey || event.ctrlKey);
            if (findKey) {
              event.preventDefault();
              onFindOpenChange(true);
            }
          }}
          className="h-full overflow-auto bg-muted/30 px-6 py-6 outline-none"
          tabIndex={0}
          role="document"
          aria-label={source.name}
        >
          <div className="mx-auto flex w-fit flex-col items-center gap-6">
            {Array.from({ length: session.state.pageCount }, (_, index) => index + 1).map((pageNumber) => (
              <PdfPageSlot
                key={pageNumber}
                pageNumber={pageNumber}
                reserved={viewport.reserve(pageNumber)}
                holders={holderRefs}
                canvases={session.canvasRefs}
                texts={session.textRefs}
                onMounted={viewport.measure}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
