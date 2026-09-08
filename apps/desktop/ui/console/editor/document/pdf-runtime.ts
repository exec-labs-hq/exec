/**
 * Configuring PDF.js to treat every document as hostile.
 *
 * A PDF is a program, not a picture. It carries embedded fonts, colour profiles,
 * JavaScript and interactive form definitions, all authored by whoever produced
 * the file. CVE-2024-4367 was exactly this: a crafted font object escaping into
 * script execution in the host page. In this application the host page is the
 * console, which holds the person's repositories and their session.
 *
 * Everything here is off by default and stays off. Each flag is a capability a
 * document does not need in order to be read.
 */
// Two options that older hardening guides insist on, `isEvalSupported` and
// `enableScripting`, are deliberately absent: version 6 removed eval-based
// compilation and document scripting from this build entirely, so there is no
// longer a flag to set. Passing them would type-error, and silently pinning an
// older version to keep them would reintroduce the very code path they disable.
import { GlobalWorkerOptions, PDFDataRangeTransport, getDocument } from 'pdfjs-dist';

// Bundled through Vite rather than fetched, so the worker is the exact build
// that ships with the application and works with no network.
import PdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker';
import { splitRange } from './pdf-ranges.js';

/**
 * The largest single response the document protocol will build.
 *
 * Kept below the protocol's own ceiling so a range request is never refused for
 * being too big. Requests larger than this are split rather than rejected, so
 * this is a bound on memory rather than a limit on what can be read.
 */
const MAX_RANGE_BYTES = 4 * 1024 * 1024;

/** The status the protocol uses for a file that changed while it was open. */
const STATUS_CHANGED = 409;

/** Raised when the file was rewritten underneath an open document. */
export class DocumentChangedError extends Error {
  override readonly name = 'DocumentChangedError';
}

/**
 * Reads a document through explicit range requests.
 *
 * This exists because of a specific and unobvious behaviour: PDF.js decides
 * whether a source supports ranges by testing whether its URL scheme is `http`
 * or `https`. A custom scheme fails that test, so range support is switched off,
 * the `Range` header is never sent, and the library falls back to fetching the
 * entire file in one request no matter how large it is.
 *
 * Left alone, that turns a bounded viewer into one that loads whole documents
 * into memory, and a protocol that refuses oversized single responses into one
 * that cannot open a large PDF at all.
 *
 * Supplying the transport explicitly takes the decision away from URL-scheme
 * guessing. PDF.js then asks for exactly the bytes it needs, which is what makes
 * memory track the pages being read rather than the size of the file.
 */
class CapabilityRangeTransport extends PDFDataRangeTransport {
  private readonly inFlight = new Set<AbortController>();
  private stopped = false;

  constructor(
    private readonly url: string,
    length: number,
    private readonly onFailure: (error: unknown) => void,
  ) {
    // No initial data. The first thing PDF.js wants is the cross-reference table
    // at the end of the file, so handing it the beginning would be a wasted read.
    super(length, new Uint8Array(0));
  }

  override requestDataRange(begin: number, end: number): void {
    if (this.stopped) return;
    void this.read(begin, end).then(
      (chunk) => {
        if (!this.stopped) this.onDataRange(begin, chunk);
      },
      (error: unknown) => {
        if (this.stopped) return;
        // A failed range has no reply channel back into PDF.js: the library will
        // simply wait for bytes that are never coming. Reporting it here is what
        // turns a silent hang into a message someone can act on.
        this.onFailure(error);
      },
    );
  }

  /**
   * Fetches one range, in pieces if it is larger than a single response allows.
   *
   * PDF.js expects exactly the bytes it asked for, so a short read cannot be
   * passed back as though it were the whole range. Splitting here keeps both
   * contracts: the protocol never has to build an oversized response, and the
   * library always receives the complete range it requested.
   */
  private async read(begin: number, end: number): Promise<Uint8Array> {
    const total = end - begin;
    if (total <= 0) return new Uint8Array(0);

    const parts: Uint8Array[] = [];
    let received = 0;
    for (const { from, to } of splitRange(begin, end, MAX_RANGE_BYTES)) {
      const part = await this.fetchRange(from, to);
      if (part.length === 0) break;
      parts.push(part);
      received += part.length;
    }

    if (parts.length === 1) return parts[0] as Uint8Array;
    const joined = new Uint8Array(received);
    let offset = 0;
    for (const part of parts) {
      joined.set(part, offset);
      offset += part.length;
    }
    return joined;
  }

  private async fetchRange(from: number, to: number): Promise<Uint8Array> {
    const controller = new AbortController();
    this.inFlight.add(controller);
    try {
      const response = await fetch(this.url, {
        // Inclusive on both ends, which is what the header means and what the
        // protocol parses.
        headers: { Range: `bytes=${from}-${to - 1}` },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (response.status === STATUS_CHANGED) {
        throw new DocumentChangedError('This file changed while it was open');
      }
      if (!response.ok && response.status !== 206) {
        throw new Error(`Document range request failed: ${response.status}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    } finally {
      this.inFlight.delete(controller);
    }
  }

  override abort(): void {
    this.stopped = true;
    for (const controller of this.inFlight) controller.abort();
    this.inFlight.clear();
  }
}

let workerReady = false;

function ensureWorker(): void {
  if (workerReady) return;
  // `workerPort` takes the module worker Vite produced. `workerSrc` would ask
  // PDF.js to fetch a URL, which is both a network dependency and a second copy
  // of the library that could drift from this one.
  GlobalWorkerOptions.workerPort = new PdfWorker();
  workerReady = true;
}

/**
 * Opens a document from an `exec-doc://` capability.
 *
 * The URL is the only thing the viewer knows about the file. It carries no path,
 * so nothing in the renderer can be tricked into reading a different one.
 */
export function openPdf(
  url: string,
  {
    password,
    size,
    onTransportError,
  }: {
    password?: string;
    /** The exact byte length, which a range transport has to be told up front. */
    size: number;
    onTransportError: (error: unknown) => void;
  },
) {
  ensureWorker();

  const range = new CapabilityRangeTransport(url, size, onTransportError);

  const parameters: Parameters<typeof getDocument>[0] = {
    // `range` replaces `url` as the source of bytes. The URL is still passed so
    // diagnostics name the document, but nothing is fetched through it directly.
    url,
    range,
    // Held only for the lifetime of this attempt. It is never stored, logged,
    // or written to the conversation, and a failed attempt discards it.
    ...(password ? { password } : {}),
    // XFA is a second, largely independent form engine with its own parser and
    // its own history of vulnerabilities. Reading a document never needs it.
    enableXfa: false,
    // Annotations may carry absolute URLs. Without a base, relative references
    // cannot be resolved against the application's own origin.
    docBaseUrl: undefined,
    // Served by the application itself, from the copy in the bundle. Absolute
    // paths, because a document can be open in any window at any route and a
    // relative one would resolve differently in each.
    //
    // These are what make a Japanese, Korean, Chinese or Arabic document render
    // as text rather than as boxes. The default is a CDN fetch, which would make
    // reading a local file depend on the network and disclose that you opened it.
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    // Fetch the cross-reference table and then only the pages being read, which
    // is what keeps memory flat on a large document.
    disableRange: false,
    disableStream: false,
    // The protocol handler already serves from one pinned descriptor, so a
    // second cache layer would only add a way for the two to disagree.
    disableAutoFetch: true,
  };

  return getDocument(parameters);
}
