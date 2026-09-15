/**
 * ExecmClient - owns the `execm` local memory engine child process (feature
 * spec T6 "Scaffold Rust local-memory process"). Same shape as `EngineClient`
 * (`packages/core/src/audio/engineClient.ts`): resolve a sibling-package
 * binary, spawn it, speak its stdio protocol, expose a typed async API.
 * `execm` speaks NDJSON (one JSON object per line) rather than the binary
 * frame protocol the audio engine uses - see `packages/memory/execm/src/protocol.rs`.
 *
 * Every public method degrades to a rejected promise (never a crash) if the
 * process is unavailable/dead; `Kernel`/`ContextBuilder` always `.catch()`
 * these so a missing/broken memory engine never blocks a voice turn.
 */

import { randomUUID } from 'node:crypto';
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processDiagnostics, type ChildLifecycleRecorder } from '../diagnostics/recorder.js';
import { ReliabilityError } from '../reliability/errors.js';
import { NdjsonSplitter } from '../core/ndjson.js';
import type { MemoryClient } from './MemoryClient.js';
import type {
  CodeRef,
  CodeSearchInput,
  MemoryCreateInput,
  MemoryListInput,
  MemoryListResult,
  MemoryNode,
  MemoryPatch,
  MemoryScope,
  MemorySearchHit,
  MemorySearchInput,
  MemoryWriteJob,
} from './types.js';

const PROTOCOL_VERSION = 1;

// --- injectable process surface (mirrors EngineChildLike) -------------------

export interface ExecmChildLike {
  stdin: {
    write(data: string): boolean;
    once?(event: 'drain', listener: () => void): void;
    removeListener?(event: 'drain', listener: () => void): void;
  } | null;
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): void } | null;
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  kill(signal?: NodeJS.Signals): boolean;
  /** Present on real ChildProcess instances. Fixtures may omit it. */
  pid?: number;
}

export type ExecmSpawnFn = (command: string, args: readonly string[]) => ExecmChildLike;

export interface ExecmClientOptions {
  dataDir: string;
  /** Skip binary resolution and run exactly this command (tests/tooling). */
  binaryPath?: string;
  spawnFn?: ExecmSpawnFn;
  /** Dev-only: disables encryption-at-rest in the engine. */
  devPlaintext?: boolean;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
  longRequestTimeoutMs?: number;
  /**
   * How long the daemon has to acknowledge a cancellation before the client
   * escalates to terminating the process.
   */
  cancelGraceMs?: number;
  writeTimeoutMs?: number;
  /** Typed process-lifecycle sink, normally the configured process recorder. */
  diagnostics?: ChildLifecycleRecorder;
}

// --- binary resolution (mirrors engineClient.ts resolveBinary) --------------

function resolveBinary(explicit?: string): { command: string; available: boolean } {
  if (explicit !== undefined) return { command: explicit, available: true };
  const env = process.env.EXEC_MEMORY_ENGINE_PATH;
  if (env !== undefined && env.length > 0) {
    return { command: env, available: existsSync(env) };
  }
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const exe = process.platform === 'win32' ? 'execm.exe' : 'execm';
  // `packages/memory` is a Cargo WORKSPACE (mirroring packages/engine); the
  // built binary lands under the workspace's own target/, not execm/target/.
  for (const rel of [
    join('..', 'memory', 'target', 'release', exe),
    join('..', 'memory', 'target', 'debug', exe),
  ]) {
    const candidate = join(root, rel);
    if (existsSync(candidate)) return { command: candidate, available: true };
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir.length > 0 && existsSync(join(dir, exe))) {
      return { command: join(dir, exe), available: true };
    }
  }
  return { command: exe, available: false };
}

// --- wire response shapes (subset we actually parse) ------------------------

interface PendingReq {
  resolve: (v: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  onAbort?: () => void;
  onProgress?: (phase: string) => void;
}

export class ExecmClient implements MemoryClient {
  readonly available: boolean;
  private command: string;
  private args: string[];
  private spawnFn: ExecmSpawnFn;
  private handshakeTimeoutMs: number;
  private requestTimeoutMs: number;
  private longRequestTimeoutMs: number;
  private writeTimeoutMs: number;
  private cancelGraceMs: number;
  private child: ExecmChildLike | null = null;
  private readonly diagnostics: ChildLifecycleRecorder | undefined;
  private splitter = new NdjsonSplitter();
  private pending = new Map<string, PendingReq>();
  /**
   * Requests whose caller has gone away and whose cancellation the daemon has
   * not acknowledged yet. Each entry holds the escalation timer that terminates
   * the process if cooperative cancellation is ignored.
   */
  private cancelling = new Map<string, NodeJS.Timeout>();
  private _ready = false;
  private readyWaiter: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(opts: ExecmClientOptions) {
    const resolved = resolveBinary(opts.binaryPath);
    this.command = resolved.command;
    this.available = resolved.available;
    this.args = ['--data-dir', opts.dataDir];
    if (opts.devPlaintext) this.args.push('--dev-plaintext');
    this.spawnFn =
      opts.spawnFn ??
      ((command, args) => nodeSpawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] }));
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs ?? 5000;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 10_000;
    this.longRequestTimeoutMs = opts.longRequestTimeoutMs ?? 120_000;
    this.writeTimeoutMs = opts.writeTimeoutMs ?? 2_000;
    this.cancelGraceMs = opts.cancelGraceMs ?? 5_000;
    this.diagnostics = opts.diagnostics ?? processDiagnostics();
  }

  get ready(): boolean {
    return this._ready;
  }

  async start(): Promise<void> {
    if (!this.available) throw new Error('execm binary not found');
    const child = this.spawnFn(this.command, this.args);
    this.child = child;
    if (typeof child.pid === 'number' && child.pid > 0) {
      this.diagnostics?.childStarted('execm', child.pid);
    }
    child.stdout?.on('data', (chunk) => this.onData(chunk));
    child.on('exit', (code, signal) => {
      this.diagnostics?.childExited({
        childName: 'execm', exitCode: code, signal, stderrTail: [],
      });
      this.onExit();
    });
    child.on('error', (err) => this.onExit(err));

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiter = null;
        this._ready = false;
        try { child.kill('SIGKILL'); } catch { /* child already exited */ }
        if (this.child === child) this.child = null;
        reject(new Error('execm handshake timeout'));
      }, this.handshakeTimeoutMs);
      this.readyWaiter = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
    });
  }

  private onData(chunk: Buffer): void {
    for (const line of this.splitter.push(chunk)) {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: any): void {
    if (msg.t === 'ready') {
      this._ready = true;
      this.readyWaiter?.resolve();
      this.readyWaiter = null;
      return;
    }
    const id = msg.id;
    if (typeof id !== 'string') return;
    const pending = this.pending.get(id);
    if (!pending) {
      // A terminal frame for a request whose caller already gave up proves the
      // daemon honoured cancellation, so the process must not be terminated.
      if (msg.t !== 'progress') this.acknowledgeCancellation(id);
      return;
    }
    if (msg.t === 'progress') {
      if (typeof msg.phase === 'string') pending.onProgress?.(msg.phase);
      return;
    }
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (pending.onAbort) pending.onAbort();
    if (msg.t === 'error') {
      pending.reject(new Error(msg.message ?? 'execm error'));
      return;
    }
    pending.resolve(msg);
  }

  /**
   * Ask the daemon to stop one request and escalate only if it does not comply.
   *
   * Cooperative cancellation keeps every other request, the in-memory caches and
   * the code indexes intact. Terminating the process is reserved for a daemon
   * that ignores cancellation altogether, which is a genuine service failure.
   */
  private requestCancellation(id: string): void {
    if (this.cancelling.has(id)) return;
    const child = this.child;
    const terminateWedgedDaemon = (): void => {
      this.cancelling.delete(id);
      // Only ever terminate the process this cancellation belonged to; a
      // restart may already have replaced it.
      if (this.child !== child) return;
      try { child?.kill('SIGKILL'); } catch { /* child already exited */ }
    };
    const timer = setTimeout(terminateWedgedDaemon, this.cancelGraceMs);
    // A watchdog must not by itself keep the host process alive.
    timer.unref?.();
    this.cancelling.set(id, timer);
    void this.send({ t: 'cancel', target: id }).catch(() => {
      // The cancellation could not be delivered at all, so no acknowledgement
      // can arrive: escalate now instead of waiting out the grace window.
      const pendingTimer = this.cancelling.get(id);
      if (pendingTimer !== undefined) clearTimeout(pendingTimer);
      terminateWedgedDaemon();
    });
  }

  /** Records that the daemon produced a terminal frame for a cancelled id. */
  private acknowledgeCancellation(id: string): boolean {
    const timer = this.cancelling.get(id);
    if (timer === undefined) return false;
    clearTimeout(timer);
    this.cancelling.delete(id);
    return true;
  }

  private onExit(err?: Error): void {
    this._ready = false;
    this.readyWaiter?.reject(err ?? new Error('execm exited'));
    this.readyWaiter = null;
    for (const timer of this.cancelling.values()) clearTimeout(timer);
    this.cancelling.clear();
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      if (p.onAbort) p.onAbort();
      p.reject(err ?? new Error('execm exited'));
    }
    this.pending.clear();
    this.child = null;
  }

  private send(payload: Record<string, unknown>): Promise<void> {
    const child = this.child;
    const stdin = child?.stdin;
    if (!child || !stdin) return Promise.reject(new Error('execm input is unavailable'));
    const line = JSON.stringify(payload) + '\n';
    try {
      if (stdin.write(line)) return Promise.resolve();
    } catch {
      return Promise.reject(new Error('execm input failed'));
    }
    if (!stdin.once) return Promise.reject(new Error('execm input is backpressured'));
    return new Promise<void>((resolve, reject) => {
      const onDrain = (): void => {
        clearTimeout(timer);
        if (child === this.child) resolve();
        else reject(new Error('execm restarted while writing'));
      };
      const timer = setTimeout(() => {
        stdin.removeListener?.('drain', onDrain);
        reject(new ReliabilityError({
          code: 'backpressure',
          message: 'The memory service stopped accepting requests.',
          retryable: true,
        }));
      }, this.writeTimeoutMs);
      stdin.once?.('drain', onDrain);
    });
  }

  private request<T>(
    payload: Record<string, unknown>,
    opts?: { signal?: AbortSignal; timeoutMs?: number; onProgress?: (phase: string) => void },
  ): Promise<T> {
    if (!this._ready || !this.child) return Promise.reject(new Error('execm not ready'));
    if (opts?.signal?.aborted) return Promise.reject(new ReliabilityError({
      code: 'cancelled', message: 'The memory request was cancelled.', retryable: false,
    }));
    const id = randomUUID();
    const timeoutMs = opts?.timeoutMs ?? this.requestTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      const finishRejected = (error: Error): void => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        clearTimeout(pending.timer);
        if (pending.onAbort) pending.onAbort();
        reject(error);
      };
      // Both paths settle the caller immediately, then let the daemon stop the
      // work cooperatively. Termination is the escalation, not the mechanism.
      const onAbort = (): void => {
        finishRejected(new ReliabilityError({
          code: 'cancelled', message: 'The memory request was cancelled.', retryable: false,
        }));
        this.requestCancellation(id);
      };
      const timer = setTimeout(() => {
        finishRejected(new ReliabilityError({
          code: 'timed_out', message: 'The memory request timed out.', retryable: true,
        }));
        this.requestCancellation(id);
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => resolve(v),
        reject,
        timer,
        onAbort: opts?.signal
          ? () => opts.signal?.removeEventListener('abort', onAbort)
          : undefined,
        onProgress: opts?.onProgress,
      });
      opts?.signal?.addEventListener('abort', onAbort, { once: true });
      void this.send({ ...payload, id }).catch((reason: unknown) => {
        finishRejected(reason instanceof Error ? reason : new Error('execm input failed'));
      });
    });
  }

  async search(
    input: MemorySearchInput,
    opts?: { signal?: AbortSignal },
  ): Promise<MemorySearchHit[]> {
    const resp = await this.request<{ hits: MemorySearchHit[] }>(
      { t: 'search', query: input.query, filters: input.filters, limit: input.limit },
      opts,
    );
    return resp.hits ?? [];
  }

  async open(input: { ref: string; maxBytes?: number }, opts?: { signal?: AbortSignal }): Promise<string> {
    const resp = await this.request<{ text: string }>(
      { t: 'open', ref: input.ref, maxBytes: input.maxBytes },
      opts,
    );
    return resp.text ?? '';
  }

  async codeSearch(input: CodeSearchInput, opts?: { signal?: AbortSignal }): Promise<CodeRef[]> {
    const resp = await this.request<{ refs: CodeRef[] }>(
      {
        t: 'code_search',
        query: input.query,
        workspaceId: input.workspaceId,
        mode: input.mode,
        limit: input.limit,
      },
      opts,
    );
    return resp.refs ?? [];
  }

  async get(id: string): Promise<MemoryNode | null> {
    const resp = await this.request<{ node?: MemoryNode }>({ t: 'get', target: id });
    return resp.node ?? null;
  }

  async list(input: MemoryListInput = {}): Promise<MemoryListResult> {
    const resp = await this.request<MemoryListResult>({
      t: 'list',
      filters: input.filters,
      limit: input.limit,
      cursor: input.cursor,
    });
    return { nodes: resp.nodes ?? [], nextCursor: resp.nextCursor };
  }

  async create(input: MemoryCreateInput): Promise<MemoryNode> {
    const resp = await this.request<{ node: MemoryNode }>({
      t: 'create',
      node: input.node,
      edges: input.edges ?? [],
    });
    return resp.node;
  }

  async update(id: string, patch: MemoryPatch): Promise<MemoryNode> {
    const resp = await this.request<{ node: MemoryNode }>({
      t: 'update',
      target: id,
      patch,
    });
    return resp.node;
  }

  async delete(id: string): Promise<void> {
    await this.request<Record<string, never>>({ t: 'delete', target: id });
  }

  async setPinned(id: string, pinned: boolean): Promise<MemoryNode> {
    const resp = await this.request<{ node: MemoryNode }>({
      t: 'pin',
      target: id,
      pinned,
    });
    return resp.node;
  }

  // --- maintenance / resource controls (feature spec T15) ------------------

  /** Engine health and resource counters (node/edge counts, WAL/snapshot sizes,
   * code-index workspaces, query-cache hit/miss). */
  async stats(): Promise<{
    nodeCount: number;
    edgeCount: number;
    walBytes: number;
    snapshotBytes: number;
    codeIndexWorkspaces: number;
    queryCacheEntries: number;
    queryCacheHits: number;
    queryCacheMisses: number;
  }> {
    const resp = await this.request<{ stats: Record<string, number> }>({ t: 'stats' });
    return (resp.stats ?? {}) as any;
  }

  /** Export all (or one user's) memory nodes and edges as plain JSON.
   * `truncated` is true when more than 5 000 nodes exist and the result was
   * capped — the caller should warn the user. */
  async exportMemory(userId?: string, opts?: { signal?: AbortSignal; onProgress?: (phase: string) => void }): Promise<{
    nodes: unknown[];
    edges: unknown[];
    truncated: boolean;
  }> {
    const resp = await this.request<{ nodes: unknown[]; edges: unknown[]; truncated: boolean }>({
      t: 'export',
      userId,
    }, { ...opts, timeoutMs: this.longRequestTimeoutMs });
    return { nodes: resp.nodes ?? [], edges: resp.edges ?? [], truncated: resp.truncated ?? false };
  }

  /** Import previously exported nodes and edges. Returns the count of nodes
   * written. Existing nodes with the same id are overwritten (WAL-safe). */
  async importMemory(nodes: unknown[], edges?: unknown[], opts?: { signal?: AbortSignal; onProgress?: (phase: string) => void }): Promise<number> {
    const resp = await this.request<{ imported: number }>({
      t: 'import',
      nodes,
      edges: edges ?? [],
    }, { ...opts, timeoutMs: this.longRequestTimeoutMs });
    return resp.imported ?? 0;
  }

  /** Ask the engine to (re)build the code index for a workspace root. Not
   * part of the `MemoryClient` interface (callers only need `codeSearch`),
   * but this is how a workspace root ever gets indexed in the first place. */
  async indexWorkspace(workspaceId: string, root: string, opts?: { signal?: AbortSignal; onProgress?: (phase: string) => void }): Promise<number> {
    const resp = await this.request<{ indexed: number }>({
      t: 'index_workspace',
      workspaceId,
      root,
    }, { ...opts, timeoutMs: this.longRequestTimeoutMs });
    return resp.indexed ?? 0;
  }

  async enqueueWrite(job: MemoryWriteJob): Promise<void> {
    await this.request<Record<string, never>>({ t: 'write', node: job.node, edges: job.edges ?? [] });
  }

  async forget(id: string): Promise<void> {
    await this.request<Record<string, never>>({ t: 'forget', target: id });
  }

  async standingContext(scope: MemoryScope): Promise<MemorySearchHit[]> {
    const resp = await this.request<{ hits: MemorySearchHit[] }>({
      t: 'standing_context',
      scope,
    });
    return resp.hits ?? [];
  }

  async prefetch(input: { partial: string; epoch: number; scope: MemoryScope }): Promise<void> {
    await this.request<Record<string, never>>({
      t: 'prefetch',
      partial: input.partial,
      epoch: input.epoch,
      scope: input.scope,
    });
  }

  async consumePrefetch(input: {
    finalText: string;
    epoch: number;
    scope: MemoryScope;
  }): Promise<MemorySearchHit[]> {
    const resp = await this.request<{ hits: MemorySearchHit[] }>({
      t: 'consume_prefetch',
      finalText: input.finalText,
      epoch: input.epoch,
      scope: input.scope,
    });
    return resp.hits ?? [];
  }

  async close(): Promise<void> {
    if (!this.child) return;
    await this.send({ t: 'shutdown' }).catch(() => undefined);
    const child = this.child;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // best-effort
        }
        resolve();
      }, 1000);
      child.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this._ready = false;
    this.child = null;
  }
}

export { PROTOCOL_VERSION as VOXM_PROTOCOL_VERSION };
