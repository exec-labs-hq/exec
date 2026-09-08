/**
 * Reading a PDF in the center pane.
 *
 * The component is a thin shell over `PdfSession`, which owns everything with a
 * lifetime. That split is deliberate: React may render this function many times
 * for one document, and may unmount it while a page render is still in flight.
 * Keeping PDF.js objects out of React state means no re-render can lose track of
 * something that has to be destroyed.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { DocumentMessage } from './DocumentMessage.js';
import { PdfSession, pageWindow } from './pdf-lifecycle.js';
import { DocumentChangedError, openPdf } from './pdf-runtime.js';
import { isCorrupt, passwordOutcome } from './pdf-errors.js';
import { findInPage, stepHit, type SearchHit } from './pdf-search.js';
import { clearHighlights, paintHighlights, rangesForMatch } from './pdf-highlight.js';
import { resolveScale, type PageBox, type ZoomMode } from './zoom.js';
import { DocumentFindBar } from './DocumentFindBar.js';
import { DocumentPasswordPrompt } from './DocumentPasswordPrompt.js';
import { PageThumbnails } from './PageThumbnails.js';
import { LOADING_COPY, noticeCopy, sizeLabel, type DocumentNoticeReason } from './document-messages.js';
import type { DocumentSource } from '../../../shared/ipc.js';

type ViewState =
  | { phase: 'loading' }
  | { phase: 'ready'; pageCount: number }
  /** Locked. `incorrect` distinguishes the first ask from a refused attempt. */
  | { phase: 'locked'; incorrect: boolean }
  | { phase: 'notice'; reason: DocumentNoticeReason };

export interface PdfViewHandle {
  openFind: () => void;
}

export function PdfDocumentView({
  source,
  url,
  zoomMode,
  onPageCount,
  onScaleChange,
  onReload,
  onOpenExternally,
  findOpen,
  onFindOpenChange,
  showThumbnails,
}: {
  source: DocumentSource;
  url: string;
  zoomMode: ZoomMode;
  onPageCount?: (count: number) => void;
  /** Reports the scale a fit mode resolved to, so the chrome can show it. */
  onScaleChange?: (scale: number) => void;
  onReload: () => void;
  onOpenExternally: () => void;
  findOpen: boolean;
  onFindOpenChange: (open: boolean) => void;
  showThumbnails: boolean;
}): React.JSX.Element {
  const [state, setState] = useState<ViewState>({ phase: 'loading' });
  const [visible, setVisible] = useState({ first: 1, last: 1 });
  const [pageBox, setPageBox] = useState<PageBox | null>(null);
  const [viewportBox, setViewportBox] = useState({ width: 0, height: 0 });
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [activeHit, setActiveHit] = useState(-1);
  const [searching, setSearching] = useState(false);
  /**
   * The password for this attempt.
   *
   * Held only as long as the document is open, never persisted and never
   * logged. Changing it reopens the document, which is why it is a dependency
   * of the effect below.
   */
  const [password, setPassword] = useState<string | undefined>(undefined);

  const sessionRef = useRef<PdfSession | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const canvasRefs = useRef(new Map<number, HTMLCanvasElement>());
  const textRefs = useRef(new Map<number, HTMLDivElement>());

  // One session per capability. A new capability is a different document even if
  // the tab and the path are unchanged, so the old one is torn down first.
  useEffect(() => {
    const session = new PdfSession();
    sessionRef.current = session;
    setState({ phase: 'loading' });
    setPageBox(null);
    setPageSizes(new Map());
    const generation = session.current;

    const loadingTask = openPdf(url, {
      password,
      size: source.size,
      onTransportError: (error) => {
        if (!session.isCurrent(generation)) return;
        setState({
          phase: 'notice',
          reason: error instanceof DocumentChangedError ? 'fileChanged' : 'loadFailed',
        });
      },
    });
    // Owned before it is known to succeed. A task that fails still holds a
    // worker and a parser, and only the session's teardown path will free them.
    session.adoptTask(loadingTask);
    loadingTask.promise.then(
      async (document) => {
        if (!session.isCurrent(generation)) {
          // Arrived after this pane moved on. The loading task owns the worker,
          // so destroying it is what actually frees the thread.
          void session.discardTask(loadingTask);
          return;
        }
        session.adoptDocument(document);
        // The first page's size is what every fit calculation is based on.
        const first = await session.page(1);
        const viewport = first?.getViewport({ scale: 1 });
        if (!session.isCurrent(generation)) return;
        if (viewport) {
          const box = { width: viewport.width, height: viewport.height };
          setPageBox(box);
          setPageSizes(new Map([[1, box]]));
        }
        setState({ phase: 'ready', pageCount: document.numPages });
        onPageCount?.(document.numPages);
      },
      (error: unknown) => {
        // The attempt is over either way, so its worker and parser go back now
        // rather than lingering until the tab closes. Repeated password attempts
        // are the case that makes this matter.
        void session.discardTask(loadingTask);
        if (!session.isCurrent(generation)) return;
        const locked = passwordOutcome(error);
        if (locked) {
          setState({ phase: 'locked', incorrect: locked === 'incorrect' });
          return;
        }
        setState({
          phase: 'notice',
          reason: isCorrupt(error) ? 'corrupt' : 'loadFailed',
        });
      },
    );

    return () => {
      sessionRef.current = null;
      canvasRefs.current.clear();
      textRefs.current.clear();
      holderRefs.current.clear();
      void session.destroy();
    };
    // `onPageCount` is intentionally excluded. It is a notification, and letting
    // an unstable callback identity reopen the document would destroy and
    // recreate a worker on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, password, source.size]);

  // The pane's size drives every fit mode, so it is measured rather than assumed.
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

  useEffect(() => onScaleChange?.(scale), [scale, onScaleChange]);

  /**
   * Each page's own size at scale 1, as it becomes known.
   *
   * Layout cannot wait for rendering. Every page is in the DOM from the moment
   * the document opens, and each one has to occupy its real height immediately
   * or the scrollbar describes a document that does not exist and the code that
   * decides which pages are on screen is reading from a stack of empty boxes.
   *
   * Page one is known at open and stands in for pages not yet measured, which is
   * exact for the overwhelming majority of documents and a close approximation
   * for the rest. Each page's true size replaces it as soon as it is fetched, so
   * the layout converges on the real document as it is read.
   */
  const [pageSizes, setPageSizes] = useState<Map<number, PageBox>>(new Map());

  /** The element for each page, which is what visibility is measured against. */
  const holderRefs = useRef(new Map<number, HTMLElement>());

  const pageCount = state.phase === 'ready' ? state.pageCount : 0;
  const window_ = useMemo(
    () => (pageCount > 0 ? pageWindow(visible, pageCount) : []),
    [visible, pageCount],
  );

  /** The space a page occupies on screen, known or estimated, in CSS pixels. */
  const reserve = useCallback(
    (pageNumber: number) => {
      const box = pageSizes.get(pageNumber) ?? pageBox;
      if (!box || box.width <= 0 || box.height <= 0) return null;
      return {
        width: Math.round(box.width * scale),
        height: Math.round(box.height * scale),
      };
    },
    [pageSizes, pageBox, scale],
  );

  // Render the window whenever it, or the scale, changes. Pages outside it are
  // trimmed in the same pass so memory tracks the window rather than the number
  // of pages ever visited.
  useEffect(() => {
    const session = sessionRef.current;
    if (!session || window_.length === 0) return;
    const generation = session.invalidate();

    for (const pageNumber of window_) {
      const canvas = canvasRefs.current.get(pageNumber);
      if (canvas) void session.render(pageNumber, canvas, scale, generation);
      const text = textRefs.current.get(pageNumber);
      if (text) void session.renderText(pageNumber, text, scale, generation);

      // Learn this page's real size while it is in hand. Reservations made from
      // page one are corrected here, so a document with a landscape insert
      // settles to the truth instead of staying subtly wrong forever.
      void session.pageSize(pageNumber).then((size) => {
        if (!size || !session.isCurrent(generation)) return;
        setPageSizes((previous) => {
          const known = previous.get(pageNumber);
          if (known && known.width === size.width && known.height === size.height) {
            return previous;
          }
          const next = new Map(previous);
          next.set(pageNumber, size);
          return next;
        });
      });
    }
    session.trimTo(window_);
  }, [window_, scale]);

  /**
   * Tracks which pages intersect the viewport.
   *
   * Measured from real element bounds rather than computed from a page height,
   * because pages in one document can differ in size and a computed guess drifts
   * from what is actually on screen.
   */
  const measure = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller || pageCount === 0) return;
    const viewTop = scroller.scrollTop;
    const viewBottom = viewTop + scroller.clientHeight;

    let first = pageCount;
    let last = 1;
    // Measured from the page elements themselves.
    //
    // These are held directly rather than walked to from the canvas. Deriving
    // the container by stepping up two parents landed on the column that holds
    // every page, so each page reported the same position and size and the
    // measurement concluded that the whole document was on screen at once.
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
  }, [pageCount]);

  // Re-measured whenever the page reservations change, not only when the scale
  // does. The first measurement happens before any page size is known, so every
  // page reports the same placeholder height and far more of them look visible
  // than really are. Without this the window would stay stuck at that opening
  // worst case, holding pixels for pages nobody is looking at.
  useEffect(() => {
    measure();
  }, [measure, scale, pageSizes, pageBox]);

  const goToPage = useCallback((pageNumber: number) => {
    const holder = holderRefs.current.get(pageNumber);
    const scroller = scrollRef.current;
    if (!holder || !scroller) return;
    scroller.scrollTo({ top: Math.max(0, holder.offsetTop - 16), behavior: 'smooth' });
  }, []);

  // Search runs over every page, including pages never scrolled into view, which
  // is why it reads extracted strings rather than the rendered layer.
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

  /**
   * Paints the matches on whatever pages are currently rendered.
   *
   * Re-run whenever the hits, the current hit, or the set of rendered pages
   * changes. A match on a page that has not been rendered has nothing to paint
   * on yet, so this runs again when that page arrives rather than trying to
   * paint ahead of it.
   */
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
      // Only rendered pages can be marked, and only those are on screen, so this
      // stays proportional to what is visible rather than to the document.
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

    return () => {
      cancelled = true;
    };
  }, [hits, activeHit, window_, scale]);

  // Marks belong to a search, not to the document. Leaving them painted after
  // the pane goes away would keep ranges alive that point into removed nodes.
  useEffect(() => clearHighlights, []);

  const closeFind = useCallback(() => {
    onFindOpenChange(false);
    setQuery('');
    clearHighlights();
    // Focus returns to the document body rather than to a page, so the next
    // keystroke scrolls the document instead of going nowhere.
    scrollRef.current?.focus();
  }, [onFindOpenChange]);

  if (state.phase === 'loading') {
    return <DocumentMessage copy={LOADING_COPY} glyph={FileText} busy />;
  }

  if (state.phase === 'locked') {
    return (
      <DocumentPasswordPrompt
        incorrect={state.incorrect}
        onSubmit={setPassword}
        onOpenExternally={onOpenExternally}
      />
    );
  }

  if (state.phase === 'notice') {
    return (
      <DocumentMessage
        copy={noticeCopy(state.reason, source.format, sizeLabel(source.sizeLimit))}
        glyph={FileText}
        actionLabel="Try again"
        onAction={onReload}
      />
    );
  }

  return (
    <div className="relative flex h-full min-h-0">
      {showThumbnails ? (
        <PageThumbnails
          session={sessionRef}
          pageCount={state.pageCount}
          activePage={visible.first}
          onSelect={goToPage}
        />
      ) : null}

      <div className="relative min-w-0 flex-1">
        {findOpen ? (
          <DocumentFindBar
            query={query}
            onQueryChange={setQuery}
            hitCount={hits.length}
            activeHit={activeHit}
            searching={searching}
            onStep={step}
            onClose={closeFind}
          />
        ) : null}

        <div
          ref={scrollRef}
          onScroll={measure}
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
            {Array.from({ length: state.pageCount }, (_, index) => index + 1).map((pageNumber) => (
              <PageSlot
                key={pageNumber}
                pageNumber={pageNumber}
                reserved={reserve(pageNumber)}
                holders={holderRefs.current}
                canvases={canvasRefs.current}
                texts={textRefs.current}
                onMounted={measure}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * One page: the painted canvas, and the selectable text over it.
 *
 * Every page is in the DOM from the start so the scrollbar reflects the whole
 * document immediately, but only pages in the window have pixels. An empty
 * canvas costs a DOM node; a rendered one costs megabytes.
 */
function PageSlot({
  pageNumber,
  reserved,
  holders,
  canvases,
  texts,
  onMounted,
}: {
  pageNumber: number;
  /** The space this page occupies whether or not it has been painted. */
  reserved: { width: number; height: number } | null;
  holders: Map<number, HTMLElement>;
  canvases: Map<number, HTMLCanvasElement>;
  texts: Map<number, HTMLDivElement>;
  onMounted: () => void;
}): React.JSX.Element {
  const attachCanvas = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (canvas) {
        canvases.set(pageNumber, canvas);
        onMounted();
      } else {
        canvases.delete(pageNumber);
      }
    },
    [pageNumber, canvases, onMounted],
  );

  const attachHolder = useCallback(
    (element: HTMLDivElement | null) => {
      if (element) {
        holders.set(pageNumber, element);
        onMounted();
      } else {
        holders.delete(pageNumber);
      }
    },
    [pageNumber, holders, onMounted],
  );

  const attachText = useCallback(
    (element: HTMLDivElement | null) => {
      if (element) texts.set(pageNumber, element);
      else texts.delete(pageNumber);
    },
    [pageNumber, texts],
  );

  return (
    <div
      ref={attachHolder}
      className="relative rounded-sm bg-background shadow-panel"
      data-page={pageNumber}
      // The size is set on the holder, not the canvas, because a released canvas
      // is resized to zero to free its backing store. If layout depended on the
      // canvas, freeing memory would collapse the page and move everything below
      // it, so the two concerns are deliberately kept apart.
      style={reserved ? { width: reserved.width, height: reserved.height } : undefined}
    >
      <canvas
        ref={attachCanvas}
        className="block rounded-sm"
        aria-hidden
        // Starts with no backing store at all. A canvas defaults to 300 by 150
        // pixels, which is invisible here because the CSS size is set below, but
        // is real memory held for every page in the document whether or not it
        // has ever been looked at.
        width={0}
        height={0}
        // Fills the reservation. Until pixels arrive this is an empty page of the
        // right size, which is what makes scrolling ahead of the renderer feel
        // like a document rather than a collapsing stack.
        style={reserved ? { width: reserved.width, height: reserved.height } : undefined}
      />
      {/*
        The text layer sits exactly over the canvas. It is transparent, so the
        page still looks like its author intended, while selection, copy, search
        and screen readers all work on real text rather than on a picture.
      */}
      <div
        ref={attachText}
        className="pdf-text-layer"
        role="region"
        aria-label={`Page ${pageNumber}`}
      />
    </div>
  );
}
