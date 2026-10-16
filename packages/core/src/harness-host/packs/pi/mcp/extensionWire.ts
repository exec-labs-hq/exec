import { Socket } from 'node:net';
import {
  PI_MCP_ERROR_MESSAGES,
  PI_MCP_FRAME_BYTES,
  PI_MCP_MAX_PENDING,
  fitsPiMcpCallFrames,
  isRecord,
} from './wire.js';
import type { PiMcpRequest, PiMcpResponse } from './wire.js';

type Request = PiMcpRequest extends infer T
  ? T extends PiMcpRequest
    ? Omit<T, 'id'>
    : never
  : never;
interface Pending {
  type: Request['type'];
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

/** A single reader survives Pi extension reloads; no token enters this process. */
export class PiMcpExtensionWire {
  private readonly pending = new Map<string, Pending>();
  private buffer = Buffer.alloc(0);
  private sequence = 0;
  private failure: Error | undefined;

  constructor(private readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => this.receive(chunk));
    socket.on('error', () => this.fail(new Error('Exec tools connection failed.')));
    socket.on('close', () => this.fail(new Error('Exec tools connection closed.')));
  }

  get failed(): boolean {
    return this.failure !== undefined;
  }

  request(request: Request, signal?: AbortSignal): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    if (signal?.aborted) {
      return Promise.reject(new Error(PI_MCP_ERROR_MESSAGES.cancelled_before_dispatch));
    }
    if (this.pending.size >= PI_MCP_MAX_PENDING) {
      return Promise.reject(new Error(PI_MCP_ERROR_MESSAGES.concurrency_limit));
    }
    const id = String(this.sequence + 1);
    const frame = JSON.stringify({ ...request, id }) + '\n';
    if (
      Buffer.byteLength(frame) > PI_MCP_FRAME_BYTES ||
      (request.type === 'call' && !fitsPiMcpCallFrames(request.name, request.arguments, id))
    ) {
      return Promise.reject(new Error(PI_MCP_ERROR_MESSAGES.request_too_large));
    }
    this.sequence++;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        if (!this.pending.has(id)) return;
        this.settle({
          id,
          error:
            request.type === 'call'
              ? PI_MCP_ERROR_MESSAGES.cancelled_after_dispatch
              : PI_MCP_ERROR_MESSAGES.cancelled_before_dispatch,
        });
        this.sendCancel(id);
      };
      const timer = setTimeout(
        () => {
          this.settle({
            id,
            error:
              request.type === 'call'
                ? PI_MCP_ERROR_MESSAGES.timeout_after_dispatch
                : 'Exec tool request timed out.',
          });
          this.sendCancel(id);
        },
        request.type === 'call' ? 130_000 : 15_000,
      );
      timer.unref();
      this.pending.set(id, {
        type: request.type,
        resolve,
        reject,
        cleanup: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
        },
      });
      signal?.addEventListener('abort', cancel, { once: true });
      this.socket.write(frame, (error) => {
        if (error) this.fail(new Error('Exec tools connection failed.'));
      });
      // Abort may occur between the initial check and listener installation.
      if (signal?.aborted) cancel();
    });
  }

  private sendCancel(targetId: string): void {
    if (this.failure || this.socket.destroyed) return;
    this.socket.write(
      JSON.stringify({ id: String(++this.sequence), type: 'cancel', targetId }) + '\n',
    );
  }

  private receive(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const newline = this.buffer.indexOf(10);
      if (newline < 0) break;
      if (newline + 1 > PI_MCP_FRAME_BYTES) {
        this.fail(new Error('Exec tool response exceeds the size limit.'));
        return;
      }
      const frame = this.buffer.subarray(0, newline).toString('utf8');
      this.buffer = this.buffer.subarray(newline + 1);
      try {
        const response: unknown = JSON.parse(frame);
        if (
          !isRecord(response) ||
          typeof response.id !== 'string' ||
          (response.error !== undefined && typeof response.error !== 'string')
        ) {
          throw new Error('Invalid response');
        }
        this.settle(response as unknown as PiMcpResponse);
      } catch {
        this.fail(new Error('Exec tools returned an invalid response.'));
        return;
      }
    }
    if (this.buffer.length >= PI_MCP_FRAME_BYTES) {
      this.fail(new Error('Exec tool response exceeds the size limit.'));
    }
  }

  private settle(response: PiMcpResponse): void {
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    pending.cleanup();
    if (response.error !== undefined) pending.reject(new Error(response.error));
    else pending.resolve(response.result);
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const [id, pending] of this.pending) {
      this.settle({
        id,
        error:
          pending.type === 'call'
            ? `${error.message} Its action may have completed.`
            : error.message,
      });
    }
    this.socket.destroy();
  }
}

export function openPiMcpExtensionWire(): PiMcpExtensionWire {
  return new PiMcpExtensionWire(new Socket({ fd: 3, readable: true, writable: true }));
}
