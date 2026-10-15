import { Worker as ThreadWorker, type Transferable } from 'node:worker_threads';
import { workerBundle } from './worker-bundle';

/** Bun provides browser-shaped workers in tests; preserve that API on Node. */
class TestWorker extends EventTarget {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private thread: ThreadWorker | null = null;
  private stopped = false;
  private queue: Array<{ value: unknown; transfer: Transferable[] }> = [];

  constructor(url: string | URL) {
    super();
    void workerBundle(url).then((source) => {
      if (this.stopped) return;
      const bootstrap = `
        import { parentPort } from 'node:worker_threads';
        globalThis.self = globalThis;
        globalThis.close = () => process.exit(0);
        parentPort.on('message', data => globalThis.onmessage?.({ data }));
      `;
      this.thread = new ThreadWorker(new URL(`data:text/javascript,${encodeURIComponent(bootstrap + source)}`));
      this.thread.on('message', (data) => {
        const event = new MessageEvent('message', { data });
        this.onmessage?.(event);
        this.dispatchEvent(event);
      });
      this.thread.on('error', (error) => this.reportError(error));
      for (const item of this.queue.splice(0)) this.thread.postMessage(item.value, item.transfer);
    }).catch((error: Error) => this.reportError(error));
  }

  postMessage(value: unknown, transfer: Transferable[] = []): void {
    if (this.stopped) return;
    if (this.thread) this.thread.postMessage(value, transfer);
    else {
      if (this.queue.length >= 32) throw new Error('Test worker message queue is full');
      this.queue.push({ value, transfer });
    }
  }

  terminate(): void {
    this.stopped = true;
    this.queue.length = 0;
    void this.thread?.terminate();
  }

  private reportError(error: unknown): void {
    const failure = error instanceof Error ? error : new Error(String(error));
    const event = Object.assign(new Event('error'), { error: failure, message: failure.message });
    this.onerror?.(event);
    this.dispatchEvent(event);
  }
}

Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TestWorker });
