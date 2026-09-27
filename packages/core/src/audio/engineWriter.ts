import type { EngineChildLike } from './engineProcess.js';

/** Serializes stdin writes, bounds queued bytes, and treats stalled drain as unhealthy. */
export class EngineWriter {
  private pendingWriteBytes = 0;
  private writeTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly currentChild: () => EngineChildLike | null,
    private readonly maxPendingWriteBytes: number,
    private readonly writeTimeoutMs: number,
    private readonly terminateUnhealthyChild: (reason: string) => void,
  ) {}

  write(buffer: Buffer): Promise<boolean> {
    if (this.pendingWriteBytes + buffer.length > this.maxPendingWriteBytes) {
      return Promise.reject(new Error('audio engine input queue is full'));
    }
    this.pendingWriteBytes += buffer.length;
    const operation = this.writeTail.then(() => this.writeNow(buffer));
    this.writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation.finally(() => {
      this.pendingWriteBytes -= buffer.length;
    });
  }

  private writeNow(buffer: Buffer): Promise<boolean> {
    const child = this.currentChild();
    const stdin = child?.stdin;
    if (!child || !stdin) return Promise.reject(new Error('audio engine input is unavailable'));
    try {
      if (stdin.write(buffer)) return Promise.resolve(true);
    } catch {
      this.terminateUnhealthyChild('audio engine input failed');
      return Promise.reject(new Error('audio engine input failed'));
    }
    if (!stdin.once) {
      this.terminateUnhealthyChild('audio engine input is backpressured');
      return Promise.reject(new Error('audio engine input is backpressured'));
    }

    return new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => {
        stdin.removeListener?.('drain', onDrain);
        this.terminateUnhealthyChild('audio engine input stopped accepting data');
        reject(new Error('audio engine input stopped accepting data'));
      }, this.writeTimeoutMs);
      const onDrain = (): void => {
        clearTimeout(timer);
        if (child !== this.currentChild()) {
          reject(new Error('audio engine restarted while writing'));
        } else {
          resolve(true);
        }
      };
      stdin.once?.('drain', onDrain);
    });
  }
}
