import { GlobalWorkerOptions, PDFDataRangeTransport, getDocument } from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker';
import { splitRange } from '../model/ranges.js';

const MAX_RANGE_BYTES = 4 * 1024 * 1024;
const STATUS_CHANGED = 409;

export class DocumentChangedError extends Error {
  override readonly name = 'DocumentChangedError';
}

class CapabilityRangeTransport extends PDFDataRangeTransport {
  private readonly inFlight = new Set<AbortController>();
  private stopped = false;

  constructor(
    private readonly url: string,
    length: number,
    private readonly onFailure: (error: unknown) => void,
  ) {
    super(length, new Uint8Array(0));
  }

  override requestDataRange(begin: number, end: number): void {
    if (this.stopped) return;
    void this.read(begin, end).then(
      (chunk) => { if (!this.stopped) this.onDataRange(begin, chunk); },
      (error: unknown) => { if (!this.stopped) this.onFailure(error); },
    );
  }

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
        headers: { Range: `bytes=${from}-${to - 1}` },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (response.status === STATUS_CHANGED) throw new DocumentChangedError('This file changed while it was open');
      if (!response.ok && response.status !== 206) throw new Error(`Document range request failed: ${response.status}`);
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
  GlobalWorkerOptions.workerPort = new PdfWorker();
  workerReady = true;
}

/** Opens a PDF only through its document capability's bounded range transport. */
export function openPdf(
  url: string,
  {
    password,
    size,
    onTransportError,
  }: {
    password?: string;
    size: number;
    onTransportError: (error: unknown) => void;
  },
) {
  ensureWorker();
  const range = new CapabilityRangeTransport(url, size, onTransportError);
  const parameters: Parameters<typeof getDocument>[0] = {
    url,
    range,
    ...(password ? { password } : {}),
    enableXfa: false,
    docBaseUrl: undefined,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    disableRange: false,
    disableStream: false,
    disableAutoFetch: true,
  };
  return getDocument(parameters);
}
