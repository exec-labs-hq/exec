/**
 * Correlated strict-JSONL command client.
 *
 * Pi RPC is not JSON-RPC: commands and events use a `type` field, and replies
 * are `{ type: 'response', id, command, success, data? }`. It does, however,
 * need the same lifecycle guarantees as JSON-RPC: newline framing, unique
 * request ids, bounded replies, and every pending request rejected at process
 * exit. Keeping that machinery here prevents the Pi pack from becoming a
 * hand-rolled protocol client.
 */

import type { JsonRpcChannel } from './jsonRpc.js';

export type JsonlValue =
  string | number | boolean | null | JsonlValue[] | { [key: string]: JsonlValue };
export type JsonlObject = { [key: string]: JsonlValue };

export class JsonlRpcError extends Error {
  constructor(
    readonly command: string,
    message: string,
    readonly data?: JsonlValue,
  ) {
    super(message);
    this.name = 'JsonlRpcError';
  }
}

export class JsonlRpcTransportError extends Error {
  constructor(
    readonly kind: 'timeout' | 'closed',
    message: string,
  ) {
    super(message);
    this.name = 'JsonlRpcTransportError';
  }
}

export interface JsonlRpcClientOptions {
  readonly channel: JsonRpcChannel;
  readonly requestTimeoutMs?: number;
  readonly onEvent?: (event: JsonlObject) => void;
  readonly onClose?: (reason: string) => void;
}

interface Pending {
  readonly command: string;
  readonly resolve: (data: JsonlObject) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/**
 * Speaks Pi's strict JSONL command protocol over one supervised child process.
 *
 * `JsonRpcChannel` is intentionally reused only for its process-safe stream
 * seam. The framing and envelope parsing here are Pi-specific.
 */
export class JsonlRpcClient {
  private readonly pending = new Map<string, Pending>();
  private nextId = 0;
  private closed = false;
  private closeReason = '';

  constructor(private readonly options: JsonlRpcClientOptions) {
    options.channel.onLine((line) => this.handleLine(line));
    options.channel.onExit((reason) => this.handleExit(reason));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  /** Send one command and await Pi's response with the matching id. */
  request(command: JsonlObject, timeoutMs?: number): Promise<JsonlObject> {
    const commandType = typeof command.type === 'string' ? command.type : 'command';
    if (this.closed) {
      return Promise.reject(
        new JsonlRpcTransportError('closed', this.closeReason || 'the agent process has exited'),
      );
    }

    this.nextId += 1;
    const id = String(this.nextId);
    const frame = { ...command, id };

    return new Promise<JsonlObject>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id);
          reject(new JsonlRpcTransportError('timeout', `${commandType} did not answer in time`));
        },
        timeoutMs ?? this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      );
      (timer as unknown as { unref?: () => void }).unref?.();

      this.pending.set(id, { command: commandType, resolve, reject, timer });
      try {
        this.options.channel.write(`${JSON.stringify(frame)}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new JsonlRpcTransportError('closed', describe(error)));
      }
    });
  }

  /** Send a command that Pi does not reply to, such as an extension UI response. */
  notify(command: JsonlObject): void {
    if (this.closed) return;
    try {
      this.options.channel.write(`${JSON.stringify(command)}\n`);
    } catch (error) {
      this.options.channel.log(`Pi command write failed: ${describe(error)}`);
    }
  }

  close(reason = 'the agent session was closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = reason;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(new JsonlRpcTransportError('closed', reason));
    }
  }

  private handleExit(reason: string): void {
    const alreadyClosed = this.closed;
    this.close(reason);
    if (!alreadyClosed) this.options.onClose?.(reason);
  }

  private handleLine(line: string): void {
    if (line === '') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.options.channel.log(`ignored non-JSON Pi line (${line.length} bytes)`);
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.options.channel.log('ignored non-object Pi frame');
      return;
    }
    const frame = parsed as JsonlObject;
    if (frame.type === 'response') {
      this.settle(frame);
      return;
    }
    try {
      this.options.onEvent?.(frame);
    } catch (error) {
      this.options.channel.log(`Pi event handler threw: ${describe(error)}`);
    }
  }

  private settle(frame: JsonlObject): void {
    const rawId = frame.id;
    if (typeof rawId !== 'string' && typeof rawId !== 'number') {
      this.options.channel.log('ignored Pi response without an id');
      return;
    }
    const entry = this.pending.get(String(rawId));
    if (!entry) {
      this.options.channel.log(`ignored Pi response for unknown request ${String(rawId)}`);
      return;
    }
    this.pending.delete(String(rawId));
    clearTimeout(entry.timer);

    if (frame.success !== true) {
      const message =
        typeof frame.error === 'string' ? frame.error : `${entry.command} was rejected by Pi`;
      entry.reject(new JsonlRpcError(entry.command, message, frame.data));
      return;
    }
    entry.resolve(asObject(frame.data));
  }
}

function asObject(value: JsonlValue | undefined): JsonlObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonlObject)
    : {};
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
