/**
 * Owning a PDF.js document without leaking it.
 *
 * PDF.js hands out a graph of objects that hold decoded image data, a worker
 * thread, and in-flight network tasks. React unmounting a component frees none
 * of it. A viewer that opens ten documents and forgets nine keeps nine workers
 * alive with their page caches, which is how a document viewer becomes the
 * reason an application is killed for memory.
 *
 * Two disciplines, both enforced here rather than left to callers:
 *
 * **Generation guards.** Every asynchronous step records the generation it
 * started in and abandons its result if the generation has moved on. Scrolling
 * fast enough starts renders faster than they finish, and without the guard a
 * stale page paints over a newer one, or a destroyed page proxy is used after
 * free.
 *
 * **Ordered teardown.** Cancel renders, drop page-level objects, destroy the
 * document, then release the transport. The order matters: destroying a document
 * while a render still references its pages throws inside PDF.js, and releasing
 * the byte source before the document is destroyed makes the destroy itself fail
 * on a read.
 */
import { TextLayer } from 'pdfjs-dist';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from 'pdfjs-dist';

/**
 * Caps the backing-store resolution of a rendered page.
 *
 * Canvas memory is width times height times four bytes, and both dimensions
 * scale with this number, so it is quadratic. On a 3x display an uncapped A4
 * page at 400% zoom is over half a gigabyte for one page. Two is past the point
 * of visible improvement on any display shipped so far.
 */
const MAX_RENDER_SCALE = 2;

/** How many pages beyond the visible range stay rendered. */
const OVERSCAN_PAGES = 1;

/**
 * The most pages that may be rendered at once, whatever measurement claims.
 *
 * This is the backstop for the memory bound. Rendered pages are the expensive
 * thing in this viewer, so the number of them held at one time is capped
 * independently of the logic that decides which ones are wanted.
 */
const MAX_WINDOW_PAGES = 12;

/**
 * Which pages to keep rendered for a given scroll position.
 *
 * Takes every page that intersects the viewport, not the single page nearest the
 * top. At low zoom several pages are visible at once, and a window built around
 * one page leaves the rest blank, which reads as a broken document rather than
 * as a loading one.
 */
export function pageWindow(
  visible: { first: number; last: number },
  pageCount: number,
): number[] {
  const first = Math.max(1, visible.first - OVERSCAN_PAGES);
  // Clamped to a hard ceiling as well as to the document.
  //
  // The window comes from measuring which pages intersect the viewport, and a
  // measurement is a thing that can be wrong. If it ever reports an implausibly
  // tall run of pages, the memory bound must still hold, so the ceiling is
  // enforced here rather than trusted to hold upstream. At any sane zoom a
  // viewport cannot contain this many pages, so it never binds in normal use.
  const ceiling = first + MAX_WINDOW_PAGES - 1;
  const last = Math.min(pageCount, visible.last + OVERSCAN_PAGES, ceiling);
  const pages: number[] = [];
  for (let page = first; page <= last; page += 1) pages.push(page);
  return pages;
}

/** The device pixel ratio to render at, capped. */
export function renderScale(devicePixelRatio: number): number {
  return Math.min(devicePixelRatio || 1, MAX_RENDER_SCALE);
}

/**
 * Frees a canvas's backing store immediately.
 *
 * Dropping the element is not enough. The backing store is owned by the
 * compositor and can outlive the JavaScript object until a garbage collection
 * that may not come under memory pressure. Resizing to zero releases it now,
 * which is the difference between a bounded viewer and one that grows for as
 * long as a person keeps scrolling.
 */
export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/** One extracted text item, and where its characters landed in the page string. */
export interface TextPiece {
  /** Index of the item within the page's text content, matching the layer. */
  itemIndex: number;
  /** Half-open range of this item's characters in the page string. */
  start: number;
  end: number;
}

/** A page's text, plus enough structure to point back at what produced it. */
export interface PageText {
  text: string;
  pieces: TextPiece[];
}

const EMPTY_PAGE_TEXT: PageText = { text: '', pieces: [] };

/**
 * The width of a gap that counts as a space between two items.
 *
 * Expressed as a fraction of the text's own height so it holds at any font size.
 * A quarter of the height is comfortably narrower than a real space and
 * comfortably wider than the kerning adjustments that split a single word across
 * several items.
 */
const SPACE_GAP_RATIO = 0.25;

/**
 * Joins extracted text items into the string a person believes is on the page.
 *
 * Naive concatenation is wrong in a way that quietly breaks search. A PDF has no
 * concept of a word: it has glyphs at coordinates. A line reading "Annual
 * Report" is routinely stored as two items with no space between them, because
 * the space is a gap in the layout rather than a character in the file. Joining
 * them directly produces "AnnualReport", and a search for the phrase that is
 * visibly on the page finds nothing.
 *
 * Inserting a space between every item is equally wrong in the other direction:
 * kerning and font changes split single words across items, so "difficult"
 * becomes "diffi cult" and the same search fails again.
 *
 * The gap between where one item ends and the next begins is what distinguishes
 * the two cases, so that is what is measured. Line ends come from the extractor
 * itself, which knows where they are.
 */
export function extractPageText(items: readonly unknown[]): PageText {
  let text = '';
  const pieces: TextPiece[] = [];
  let previous: { endX: number; y: number; height: number } | null = null;

  items.forEach((raw, itemIndex) => {
    const item = raw as {
      str?: string;
      width?: number;
      height?: number;
      hasEOL?: boolean;
      transform?: number[];
    };
    if (typeof item.str !== 'string') return;

    const transform = item.transform ?? [];
    const x = transform[4] ?? 0;
    const y = transform[5] ?? 0;
    const height = item.height || Math.abs(transform[3] ?? 0) || 1;

    if (previous && item.str.length > 0) {
      const sameLine = Math.abs(y - previous.y) <= height * 0.5;
      const gap = x - previous.endX;
      const endsOpen = !/\s$/.test(text);
      const startsOpen = !/^\s/.test(item.str);
      if (!sameLine) {
        text += '\n';
      } else if (endsOpen && startsOpen && gap > height * SPACE_GAP_RATIO) {
        text += ' ';
      }
    }

    const start = text.length;
    text += item.str;
    pieces.push({ itemIndex, start, end: text.length });

    if (item.hasEOL) {
      text += '\n';
      previous = null;
    } else {
      previous = { endX: x + (item.width ?? 0), y, height };
    }
  });

  return { text, pieces };
}

/**
 * One open PDF, and everything that has to be undone to close it.
 *
 * Deliberately not a React hook. Lifetime here is not the component's lifetime:
 * a document survives re-renders and must be destroyed exactly once, on a path
 * that runs even when the component is being unmounted by an error boundary.
 */
export class PdfSession {
  private generation = 0;
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private document: PDFDocumentProxy | null = null;
  private readonly pages = new Map<number, PDFPageProxy>();
  private readonly renders = new Map<number, RenderTask>();
  /**
   * Every canvas holding pixels, by the page it holds them for.
   *
   * Keyed by page rather than collected in a set, because the set could only be
   * emptied all at once. Freeing pixels page by page is the whole point of the
   * page window: without it a canvas keeps its backing store from the moment it
   * is first painted until the document closes, and scrolling through a long
   * document accumulates every page it ever displayed.
   */
  private readonly canvases = new Map<number, HTMLCanvasElement>();
  private readonly textLayers = new Map<number, TextLayer>();
  /** Extracted page text, kept for search so a query does not re-parse. */
  private readonly text = new Map<number, PageText>();
  private destroyed = false;

  /** Bumped whenever outstanding work becomes irrelevant. */
  invalidate(): number {
    this.generation += 1;
    return this.generation;
  }

  get current(): number {
    return this.generation;
  }

  /** True when work from `generation` may still be applied. */
  isCurrent(generation: number): boolean {
    return !this.destroyed && generation === this.generation;
  }

  /**
   * Takes ownership of a load attempt before it is known to succeed.
   *
   * This runs at the moment the task is created rather than when its promise
   * resolves, because a task that never resolves still owns worker and parser
   * resources. A rejected attempt is the common case, not an exotic one: every
   * wrong password on a protected document produces one, and a viewer that only
   * adopted successful loads would leak a parser per attempt while the person
   * was still typing.
   */
  adoptTask(loadingTask: PDFDocumentLoadingTask): void {
    // A task started after teardown began is destroyed rather than stored,
    // because nothing will ever come back to close it.
    if (this.destroyed) {
      void loadingTask.destroy();
      return;
    }
    this.loadingTask = loadingTask;
  }

  /** Records the opened document. The task was adopted when it was created. */
  adoptDocument(document: PDFDocumentProxy): void {
    if (this.destroyed) return;
    this.document = document;
  }

  /**
   * Discards a finished attempt, freeing its worker and parser.
   *
   * Used when a load fails and the pane stays alive waiting for another try, so
   * the failed attempt does not sit on resources until the tab closes.
   */
  async discardTask(loadingTask: PDFDocumentLoadingTask): Promise<void> {
    if (this.loadingTask === loadingTask) this.loadingTask = null;
    await loadingTask.destroy().catch(() => {
      // A failed load can already have released its worker. This is disposal
      // only, so there is no active document or user-visible state to recover.
      return undefined;
    });
  }

  get pageCount(): number {
    return this.document?.numPages ?? 0;
  }

  /**
   * A page's size in PDF units, at scale 1.
   *
   * Separate from rendering because layout needs to know how much room a page
   * takes before, and whether or not, its pixels are ever painted.
   */
  async pageSize(pageNumber: number): Promise<{ width: number; height: number } | null> {
    const page = await this.page(pageNumber);
    if (!page) return null;
    const viewport = page.getViewport({ scale: 1 });
    return { width: viewport.width, height: viewport.height };
  }

  /** Fetches a page proxy once and remembers it for the document's lifetime. */
  async page(pageNumber: number): Promise<PDFPageProxy | null> {
    if (!this.document || this.destroyed) return null;
    const existing = this.pages.get(pageNumber);
    if (existing) return existing;

    const generation = this.generation;
    const page = await this.document.getPage(pageNumber);
    // The document may have been closed while this was in flight. Releasing it
    // here is the only chance; nothing else knows it exists.
    if (!this.isCurrent(generation)) {
      page.cleanup();
      return null;
    }
    this.pages.set(pageNumber, page);
    return page;
  }

  /**
   * Renders one page, replacing any render already running for it.
   *
   * Replacing rather than queueing is what keeps scrolling responsive. A queued
   * render for a page that has already scrolled away is work whose result will
   * be discarded, and it delays the page the person is actually looking at.
   */
  async render(
    pageNumber: number,
    canvas: HTMLCanvasElement,
    zoom: number,
    generation: number,
  ): Promise<boolean> {
    const page = await this.page(pageNumber);
    if (!page || !this.isCurrent(generation)) return false;

    this.cancelRender(pageNumber);

    const scale = renderScale(window.devicePixelRatio) * zoom;
    const viewport = page.getViewport({ scale });
    const context = canvas.getContext('2d');
    if (!context) return false;

    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    // CSS size is the layout size; the backing store above is the pixel size.
    canvas.style.width = `${Math.floor(viewport.width / renderScale(window.devicePixelRatio))}px`;
    canvas.style.height = `${Math.floor(viewport.height / renderScale(window.devicePixelRatio))}px`;
    this.canvases.set(pageNumber, canvas);

    const task = page.render({ canvas, canvasContext: context, viewport });
    this.renders.set(pageNumber, task);
    try {
      await task.promise;
      return this.isCurrent(generation);
    } catch {
      // A cancelled render rejects. That is the normal path when a person
      // scrolls, not a failure worth surfacing.
      return false;
    } finally {
      if (this.renders.get(pageNumber) === task) this.renders.delete(pageNumber);
    }
  }

  /**
   * Paints one page into a thumbnail canvas.
   *
   * Deliberately not routed through `render`: thumbnails are not part of the
   * page window, must not cancel a full-size render of the same page, and are
   * drawn at a device pixel ratio of 1 because at 96 pixels wide the extra
   * resolution is invisible and costs four times the memory for every page in
   * the rail.
   */
  async renderThumbnail(
    pageNumber: number,
    canvas: HTMLCanvasElement,
    width: number,
  ): Promise<boolean> {
    if (!this.document || this.destroyed) return false;
    const generation = this.generation;
    // Fetched directly rather than through `page()` so a thumbnail never adds an
    // entry to the page cache that `trimTo` would then have to reason about.
    const page = await this.document.getPage(pageNumber);
    try {
      if (!this.isCurrent(generation)) return false;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: width / base.width });
      const context = canvas.getContext('2d');
      if (!context) return false;

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      // Thumbnails are owned by the rail that requested them and are released
      // when it unmounts, so they are deliberately not part of the page window.
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      return this.isCurrent(generation);
    } catch {
      return false;
    } finally {
      // Released immediately. A thumbnail is drawn once and never updated, so
      // holding the page would keep 400 pages alive to show a rail.
      page.cleanup();
    }
  }

  cancelRender(pageNumber: number): void {
    const task = this.renders.get(pageNumber);
    if (!task) return;
    task.cancel();
    this.renders.delete(pageNumber);
  }

  /**
   * Draws the invisible, selectable text over a rendered page.
   *
   * A canvas is a picture, so without this a PDF cannot be selected, copied,
   * searched or read by a screen reader. PDF.js positions transparent spans to
   * match the painted glyphs, which is what makes the page behave like text
   * while still looking exactly as its author intended.
   */
  async renderText(
    pageNumber: number,
    container: HTMLElement,
    zoom: number,
    generation: number,
  ): Promise<void> {
    const page = await this.page(pageNumber);
    if (!page || !this.isCurrent(generation)) return;

    // A layer already exists for this page: reposition it instead of rebuilding,
    // which is what keeps an active selection alive across a zoom change.
    const existing = this.textLayers.get(pageNumber);
    const viewport = page.getViewport({ scale: zoom });

    // The layer's own stylesheet is written in terms of these, and PDF.js leaves
    // setting them to the caller. Without them the whole layer collapses to its
    // unscaled size: text sits at the wrong place and the wrong size over the
    // page, which is invisible because it is transparent and immediately obvious
    // the moment anyone selects a line or a search result is marked.
    container.style.setProperty('--total-scale-factor', String(zoom));
    container.style.setProperty('--scale-round-x', '1px');
    container.style.setProperty('--scale-round-y', '1px');
    if (existing) {
      existing.update({ viewport, onBefore: () => { container.textContent = ''; } });
      return;
    }

    const layer = new TextLayer({
      textContentSource: page.streamTextContent(),
      container,
      viewport,
    });
    this.textLayers.set(pageNumber, layer);
    try {
      await layer.render();
    } catch {
      // A cancelled or superseded layer is not a failure worth surfacing: the
      // page still renders, it just is not selectable for this moment.
      return;
    }
    if (!this.isCurrent(generation)) {
      layer.cancel();
      this.textLayers.delete(pageNumber);
    }
  }

  /**
   * The plain text of one page, cached.
   *
   * Search reads this rather than the text layer, because a person can search a
   * page that has never been scrolled into view and therefore has no layer.
   */
  async textOf(pageNumber: number): Promise<PageText> {
    const cached = this.text.get(pageNumber);
    if (cached !== undefined) return cached;
    const page = await this.page(pageNumber);
    if (!page) return EMPTY_PAGE_TEXT;
    const content = await page.getTextContent();
    const value = extractPageText(content.items);
    this.text.set(pageNumber, value);
    return value;
  }

  /**
   * The elements the text layer built for a page, in extraction order.
   *
   * This is the bridge from a search hit, which is an offset into a string, to
   * something that can actually be marked on screen. PDF.js builds one element
   * per text item and exposes them in the same order the items were extracted,
   * so an item index is enough to find the element that displays it.
   */
  textDivsOf(pageNumber: number): HTMLElement[] | null {
    const layer = this.textLayers.get(pageNumber);
    return layer ? (layer.textDivs as HTMLElement[]) : null;
  }

  /**
   * Drops pages that have scrolled out of the window.
   *
   * `cleanup()` releases a page's decoded image and font data while leaving the
   * proxy usable, so scrolling back re-renders from the already-parsed document
   * rather than reopening it.
   */
  trimTo(keep: readonly number[]): void {
    const kept = new Set(keep);
    for (const [pageNumber, page] of this.pages) {
      if (kept.has(pageNumber)) continue;
      this.cancelRender(pageNumber);
      this.textLayers.get(pageNumber)?.cancel();
      this.textLayers.delete(pageNumber);
      page.cleanup();
      this.pages.delete(pageNumber);
    }

    // Pixels are released separately from page proxies, and this is the part
    // that actually bounds memory. A page proxy is kilobytes; its canvas is
    // several megabytes at reading zoom, and the compositor holds that until the
    // backing store is explicitly resized away.
    for (const [pageNumber, canvas] of this.canvases) {
      if (kept.has(pageNumber)) continue;
      releaseCanvas(canvas);
      this.canvases.delete(pageNumber);
    }
    // Extracted strings are small and expensive to rebuild, and search needs
    // them for pages that are not on screen, so they deliberately outlive the
    // page window. The document's own destroy clears them.
  }

  /**
   * Closes the document and everything reachable from it.
   *
   * Idempotent, because unmount and an error boundary can both reach it, and
   * ordered, because PDF.js throws if these steps are taken out of order.
   */
  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.generation += 1;

    // 1. Stop work that would touch objects about to be freed.
    for (const task of this.renders.values()) task.cancel();
    this.renders.clear();

    // 2. Page-level objects, before the document that owns them. Text layers
    //    first, because they hold references into the pages.
    for (const layer of this.textLayers.values()) layer.cancel();
    this.textLayers.clear();
    this.text.clear();
    for (const page of this.pages.values()) page.cleanup();
    this.pages.clear();

    // 3. Canvas backing stores, which the compositor owns rather than the heap.
    for (const canvas of this.canvases.values()) releaseCanvas(canvas);
    this.canvases.clear();

    // 4. Document-level caches: fonts, and any page the trim above missed.
    //    Released before the transport, because releasing it is a read.
    try {
      await this.document?.cleanup();
    } catch {
      // A document that failed to open has nothing to clean. Teardown must
      // continue regardless: the worker below is the expensive part.
    }
    this.document = null;

    // 5. The loading task, which owns both the document and the worker thread.
    //    This is the only destroy in PDF.js that frees the worker, so skipping
    //    it leaks a whole thread with its page cache attached.
    try {
      await this.loadingTask?.destroy();
    } catch {
      // Already gone.
    }
    this.loadingTask = null;
  }
}
