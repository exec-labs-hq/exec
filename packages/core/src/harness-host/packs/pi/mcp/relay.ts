/** Credential-free tool forwarding on one inherited, conversation-owned pipe. */
import type { Duplex } from 'node:stream';
import type { PiMcpClient } from './client.js';
import {
  PI_MCP_ERROR_MESSAGES, PI_MCP_FRAME_BYTES, PI_MCP_MAX_PENDING, PiMcpCallError, isPiMcpRequest,
  type PiMcpCatalog, type PiMcpRequest, type PiMcpResponse,
} from './wire.js';

export interface PiMcpRelayOptions {
  readonly client: PiMcpClient;
  readonly worktreePath: string;
  readonly scoped: boolean;
  readonly resumeSessionFile: string | null;
  readonly instructions: string;
  readonly onFailure?: (error: Error) => void;
}

export class PiMcpRelay {
  private buffer = Buffer.alloc(0);
  private failure?: Error;
  private ready = false;
  private initialReady = false;
  private catalog?: PiMcpCatalog;
  private readonly calls = new Map<string, AbortController>();
  private readonly waiters = new Set<{ initial: boolean; resolve: () => void; reject: (error: Error) => void }>();
  /** Exact identity history, compacted only over contiguous admitted ordinals. */
  private floor = 0;
  private readonly aboveFloor = new Set<number>();

  constructor(private readonly stream: Duplex, private readonly options: PiMcpRelayOptions) {
    stream.on('data', (chunk: Buffer) => this.receive(chunk));
    stream.on('error', () => this.fail('Exec tools connection failed.'));
    stream.on('close', () => this.fail('Exec tools connection closed.'));
    stream.on('end', () => this.fail('Exec tools connection closed.'));
  }

  async waitReady(timeoutMs = 8_000, initial = false): Promise<void> {
    if (this.failure) throw this.failure;
    if (initial ? this.initialReady : this.ready) return;
    await new Promise<void>((resolve, reject) => {
      const waiter = { initial, resolve: () => finish(), reject: (error: Error) => finish(error) };
      const timer = setTimeout(() => finish(new Error('Pi did not attach the Exec tools in time.')), timeoutMs);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        if (error) reject(error); else resolve();
      };
      this.waiters.add(waiter);
    });
  }

  close(): void { this.fail('Exec tools connection closed.'); }

  assertReady(): void {
    if (this.failure) throw this.failure;
    if (!this.ready) throw new Error('Pi has not attached the Exec tools.');
  }

  private receive(chunk: Buffer): void {
    if (this.failure) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (!this.failure) {
      const newline = this.buffer.indexOf(10);
      if (newline < 0) break;
      if (newline + 1 > PI_MCP_FRAME_BYTES) { this.fail('Exec tool request is too large.'); return; }
      const line = this.buffer.subarray(0, newline).toString('utf8');
      this.buffer = this.buffer.subarray(newline + 1);
      try {
        const request: unknown = JSON.parse(line);
        if (!isPiMcpRequest(request)) throw new Error();
        if (!this.admit(request.id)) continue;
        void this.dispatch(request).catch(() => this.reply({ id: request.id, error: 'Exec tools are unavailable.' }));
      } catch { this.fail('Pi sent an invalid Exec tool request.'); }
    }
    if (this.buffer.length >= PI_MCP_FRAME_BYTES) this.fail('Exec tool request is too large.');
  }

  private admit(id: string): boolean {
    if (!/^[1-9][0-9]{0,15}$/.test(id)) throw new Error();
    const ordinal = Number(id);
    if (!Number.isSafeInteger(ordinal)) throw new Error();
    if (ordinal <= this.floor || this.aboveFloor.has(ordinal)) return false;
    if (ordinal > this.floor + 32 || this.aboveFloor.size >= 32) throw new Error();
    this.aboveFloor.add(ordinal);
    while (this.aboveFloor.delete(this.floor + 1)) this.floor += 1;
    return true;
  }

  private async dispatch(request: PiMcpRequest): Promise<void> {
    if (request.type === 'catalog') {
      this.catalog = {
        revision: this.options.client.revision,
        tools: [...this.options.client.listTools()],
        instructions: this.options.client.listTools().length > 0
          ? [this.options.client.instructions, this.options.instructions].filter(Boolean).join('\n\n') : '',
        worktreePath: this.options.worktreePath,
        scoped: this.options.scoped,
        resumeSessionFile: this.options.resumeSessionFile,
      };
      this.reply({ id: request.id, result: this.catalog });
      return;
    }
    if (request.type === 'ready') {
      const expected = this.catalog?.tools.map((tool) => tool.name).sort();
      if (request.error || !expected || request.revision !== this.catalog?.revision ||
          request.revision !== this.options.client.revision ||
          JSON.stringify([...request.toolNames].sort()) !== JSON.stringify(expected)) {
        this.fail('Pi could not register the Exec tools.');
        return;
      }
      this.initialReady = true;
      // A resumed process emits session_start once before its switch completes.
      if (this.options.resumeSessionFile === null || request.sessionFile === this.options.resumeSessionFile) {
        this.ready = true;
      }
      for (const waiter of this.waiters) if (waiter.initial || this.ready) waiter.resolve();
      this.reply({ id: request.id, result: {} });
      return;
    }
    if (request.type === 'cancel') {
      this.calls.get(request.targetId)?.abort();
      this.reply({ id: request.id, result: {} });
      return;
    }
    if (this.options.scoped && !this.ready) {
      this.reply({ id: request.id, error: PI_MCP_ERROR_MESSAGES.not_ready });
      return;
    }
    if (this.calls.size >= PI_MCP_MAX_PENDING) {
      this.reply({ id: request.id, error: PI_MCP_ERROR_MESSAGES.concurrency_limit });
      return;
    }
    const controller = new AbortController();
    this.calls.set(request.id, controller);
    try {
      const result = await this.options.client.callTool(request.name, request.arguments, controller.signal);
      this.reply({ id: request.id, result });
    } catch (error) {
      // Vendor/provider exceptions may contain credentials. Recovery codes from a
      // valid MCP tool result remain in result.content/structuredContent instead.
      const code = controller.signal.aborted
        ? 'cancelled_after_dispatch'
        : error instanceof PiMcpCallError
          ? error.code
          : 'unavailable';
      this.reply({ id: request.id, error: PI_MCP_ERROR_MESSAGES[code] });
    } finally { this.calls.delete(request.id); }
  }

  private reply(response: PiMcpResponse): void {
    if (this.failure || this.stream.destroyed) return;
    let frame = JSON.stringify(response) + '\n';
    if (Buffer.byteLength(frame) > PI_MCP_FRAME_BYTES) {
      frame = JSON.stringify({ id: response.id, error: PI_MCP_ERROR_MESSAGES.response_too_large }) + '\n';
    }
    // Bound writable buffering independently of the number of active calls.
    if (this.stream.writableLength + Buffer.byteLength(frame) > PI_MCP_FRAME_BYTES * 2) {
      this.fail('Exec tools connection is not accepting responses.');
      return;
    }
    this.stream.write(frame, (error) => { if (error) this.fail('Exec tools connection failed.'); });
  }

  private fail(message: string): void {
    if (this.failure) return;
    this.failure = new Error(message);
    this.buffer = Buffer.alloc(0);
    for (const controller of this.calls.values()) controller.abort();
    for (const waiter of this.waiters) waiter.reject(this.failure);
    this.stream.destroy();
    this.options.onFailure?.(this.failure);
  }
}
