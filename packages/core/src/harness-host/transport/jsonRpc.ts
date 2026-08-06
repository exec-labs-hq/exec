/**
 * Line-delimited JSON-RPC 2.0 client for a supervised child process.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4, reused by T5/T6/T8).
 *
 * Codex's `app-server` and ACP agents speak framed JSON-RPC over stdio.
 * Pi RPC is strict JSONL with a different envelope and therefore uses the
 * sibling `jsonlRpc.ts` client over the same supervised process channel.
 *
 * ```text
 *   request(method, params) ---> stdin   one JSON object per line
 *   pending.get(id)         <--- stdout  {"id":N,"result"|"error":...}
 *   onNotification          <--- stdout  {"method":...,"params":...}
 *   onServerRequest         <--- stdout  {"id":N,"method":...,"params":...}
 *                           ---> stdin   {"id":N,"result":...}
 * ```
 *
 * ## The rules this class exists to enforce
 *
 * 1. **The transport is bidirectional.** A server request (an approval prompt) is
 *    distinguished from a notification by the presence of `id`, and *must* be
 *    answered or the agent blocks forever. Treating it as a notification is the
 *    single most common way to hang an agent integration.
 * 2. **Every request is correlated and bounded.** A vendor that never answers
 *    surfaces as a timeout, not as a promise nobody settles.
 * 3. **A reply for an unknown id is dropped**, never applied to a later request
 *    that happens to reuse the id.
 * 4. **A malformed line is reported and skipped.** One bad line must not take
 *    down a live session.
 * 5. **Process exit rejects every pending request**, so no caller waits out a
 *    timeout for an answer that can never come.
 * 6. **Nothing here interprets a payload.** Vendor semantics belong to the pack.
 *
 * Deliberately absent: reconnection. A dead agent process means a dead session,
 * and the Harness Host reports that rather than silently resurrecting one, since
 * a vendor's conversation state does not survive its process.
 */

/** A JSON value, as it appears on the wire. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** The subset of a child process this transport needs. Injected for tests. */
export interface JsonRpcChannel {
  /** Write one already-newline-terminated line. */
  write(line: string): void;
  /** Register the line consumer. Called once. */
  onLine(handler: (line: string) => void): void;
  /** Register the exit consumer. Called once. */
  onExit(handler: (reason: string) => void): void;
  /** Diagnostics. Never protocol; never user text or secrets. */
  log(message: string): void;
}

/** A JSON-RPC error the peer returned. */
export class JsonRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: JsonValue,
  ) {
    super(message);
    this.name = 'JsonRpcError';
  }
}

/** The transport itself failed: timeout, or the process went away. */
export class JsonRpcTransportError extends Error {
  constructor(
    readonly kind: 'timeout' | 'closed',
    message: string,
  ) {
    super(message);
    this.name = 'JsonRpcTransportError';
  }
}

/** A request the peer sent us. Answer with `respond` or `respondError`. */
export interface ServerRequest {
  readonly id: JsonValue;
  readonly method: string;
  readonly params: JsonObject;
}

export interface JsonRpcClientOptions {
  readonly channel: JsonRpcChannel;
  /** Default per-request deadline. */
  readonly requestTimeoutMs?: number;
  /** Notifications the peer sends us. Never awaited by the peer. */
  readonly onNotification?: (method: string, params: JsonObject) => void;
  /**
   * Requests the peer sends us. The peer *is* blocked until we answer, so a
   * handler that throws still produces an error response rather than a hang.
   */
  readonly onServerRequest?: (request: ServerRequest) => void;
  /** Called once when the process exits, after pending requests are rejected. */
  readonly onClose?: (reason: string) => void;
}

interface Pending {
  resolve: (value: JsonObject) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  method: string;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export class JsonRpcClient {
  private readonly pending = new Map<string, Pending>();
  private nextId = 0;
  private closed = false;
  private closeReason = '';

  constructor(private readonly options: JsonRpcClientOptions) {
    options.channel.onLine((line) => this.handleLine(line));
    options.channel.onExit((reason) => this.handleExit(reason));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** Number of in-flight requests. Read by tests and health reporting. */
  get pendingCount(): number {
    return this.pending.size;
  }

  /**
   * Send a request and wait for its correlated reply.
   *
   * Rejects with {@link JsonRpcError} when the peer returned an error, and with
   * {@link JsonRpcTransportError} when the transport itself failed. Callers care
   * about that difference: the first is the agent saying no, the second is Exec
   * losing the agent.
   */
  request(method: string, params: JsonObject = {}, timeoutMs?: number): Promise<JsonObject> {
    if (this.closed) {
      return Promise.reject(
        new JsonRpcTransportError('closed', this.closeReason || 'the agent process has exited'),
      );
    }
    this.nextId += 1;
    const id = String(this.nextId);
    const line = `${JSON.stringify({ jsonrpc: '2.0', id: this.nextId, method, params })}\n`;

    return new Promise<JsonObject>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          // Drop the slot before rejecting: a late answer must be discarded, not
          // applied to whichever request reuses this id next.
          this.pending.delete(id);
          reject(new JsonRpcTransportError('timeout', `${method} did not answer in time`));
        },
        timeoutMs ?? this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      );
      // `unref` keeps a pending timer from holding the process open. Guarded
      // because a browser-style timer has no such method.
      (timer as unknown as { unref?: () => void }).unref?.();

      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.options.channel.write(line);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new JsonRpcTransportError('closed', describe(error)));
      }
    });
  }

  /** Send a notification. Fire and forget by definition; the peer never replies. */
  notify(method: string, params?: JsonObject): void {
    if (this.closed) return;
    const message =
      params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params };
    try {
      this.options.channel.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.options.channel.log(`notify ${method} failed: ${describe(error)}`);
    }
  }

  /** Answer a server request with a result. */
  respond(id: JsonValue, result: JsonObject): void {
    this.writeReply({ jsonrpc: '2.0', id, result });
  }

  /** Answer a server request with an error, so the peer stops waiting. */
  respondError(id: JsonValue, code: number, message: string): void {
    this.writeReply({ jsonrpc: '2.0', id, error: { code, message } });
  }

  private writeReply(message: Record<string, JsonValue>): void {
    if (this.closed) return;
    try {
      this.options.channel.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.options.channel.log(`reply failed: ${describe(error)}`);
    }
  }

  /**
   * Reject every pending request and stop accepting new ones.
   *
   * Idempotent, because both an explicit close and a process exit reach here.
   */
  close(reason = 'the agent session was closed'): void {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = reason;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.reject(new JsonRpcTransportError('closed', reason));
    }
  }

  private handleExit(reason: string): void {
    const alreadyClosed = this.closed;
    this.close(reason);
    if (!alreadyClosed) this.options.onClose?.(reason);
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed === '') return;

    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      // A vendor writing a stray non-JSON line to stdout is a contract
      // violation, but not a reason to kill a live session.
      this.options.channel.log(`ignored non-JSON line (${trimmed.length} bytes)`);
      return;
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      this.options.channel.log('ignored non-object JSON-RPC message');
      return;
    }
    const frame = message as Record<string, unknown>;

    // `id` present with `result`/`error` is a reply. `id` present with `method`
    // is a request *to us*. `method` alone is a notification. Codex omits the
    // `jsonrpc` field on replies, so it must never be part of this decision.
    const hasId = frame.id !== undefined && frame.id !== null;
    const method = typeof frame.method === 'string' ? frame.method : null;

    if (hasId && method === null) {
      this.settle(frame);
      return;
    }
    if (hasId && method !== null) {
      this.dispatchServerRequest(frame.id as JsonValue, method, frame.params);
      return;
    }
    if (method !== null) {
      try {
        this.options.onNotification?.(method, asObject(frame.params));
      } catch (error) {
        this.options.channel.log(`notification handler for ${method} threw: ${describe(error)}`);
      }
      return;
    }
    this.options.channel.log('ignored JSON-RPC frame with neither id nor method');
  }

  private settle(frame: Record<string, unknown>): void {
    const id = String(frame.id);
    const entry = this.pending.get(id);
    if (!entry) {
      // Already timed out, or a reply from before a restart.
      this.options.channel.log(`ignored reply for unknown request ${id}`);
      return;
    }
    this.pending.delete(id);
    clearTimeout(entry.timer);

    if (frame.error !== undefined && frame.error !== null) {
      const error = asObject(frame.error);
      entry.reject(
        new JsonRpcError(
          typeof error.code === 'number' ? error.code : -32_603,
          typeof error.message === 'string' ? error.message : `${entry.method} failed`,
          error.data,
        ),
      );
      return;
    }
    entry.resolve(asObject(frame.result));
  }

  /**
   * Hand a server request to the pack.
   *
   * A handler that throws, or no handler at all, still produces an error reply.
   * Silence here means the agent waits forever on an approval prompt nobody can
   * see, which presents to the user as a permanently stuck task.
   */
  private dispatchServerRequest(id: JsonValue, method: string, params: unknown): void {
    if (!this.options.onServerRequest) {
      this.respondError(id, -32_601, `${method} is not supported by this client`);
      return;
    }
    try {
      this.options.onServerRequest({ id, method, params: asObject(params) });
    } catch (error) {
      this.options.channel.log(`server request ${method} threw: ${describe(error)}`);
      this.respondError(id, -32_603, 'the client could not handle that request');
    }
  }
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
