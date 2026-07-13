/**
 * VoxmClient — owns the `voxm` local memory engine child process (feature
 * spec T6 "Scaffold Rust memory sidecar"). Same shape as `EngineClient`
 * (`packages/core/src/audio/engineClient.ts`): resolve a sibling-package
 * binary, spawn it, speak its stdio protocol, expose a typed async API.
 * `voxm` speaks NDJSON (one JSON object per line) rather than the binary
 * frame protocol `voxd` uses — see `packages/memory/voxm/src/protocol.rs`.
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
import { NdjsonSplitter } from '../sidecar/protocol.js';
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

export interface VoxmChildLike {
  stdin: { write(data: string): boolean } | null;
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): void } | null;
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void;
  on(event: 'error', listener: (err: Error) => void): void;
  kill(signal?: NodeJS.Signals): boolean;
}

export type VoxmSpawnFn = (command: string, args: readonly string[]) => VoxmChildLike;

export interface VoxmClientOptions {
  dataDir: string;
  /** Skip binary resolution and run exactly this command (tests/tooling). */
  binaryPath?: string;
  spawnFn?: VoxmSpawnFn;
  /** Dev-only: disables encryption-at-rest in the engine. */
  devPlaintext?: boolean;
  handshakeTimeoutMs?: number;
}

// --- binary resolution (mirrors engineClient.ts resolveBinary) --------------

function resolveBinary(explicit?: string): { command: string; available: boolean } {
  if (explicit !== undefined) return { command: explicit, available: true };
  const env = process.env.VOX_MEMORY_ENGINE_PATH;
  if (env !== undefined && env.length > 0) {
    return { command: env, available: existsSync(env) };
  }
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const exe = process.platform === 'win32' ? 'voxm.exe' : 'voxm';
  // `packages/memory` is a Cargo WORKSPACE (mirroring packages/engine); the
  // built binary lands under the workspace's own target/, not voxm/target/.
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
}

export class VoxmClient implements MemoryClient {
  readonly available: boolean;
  private command: string;
  private args: string[];
  private spawnFn: VoxmSpawnFn;
  private handshakeTimeoutMs: number;
  private child: VoxmChildLike | null = null;
  private splitter = new NdjsonSplitter();
  private pending = new Map<string, PendingReq>();
  private _ready = false;
  private readyWaiter: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(opts: VoxmClientOptions) {
    const resolved = resolveBinary(opts.binaryPath);
    this.command = resolved.command;
    this.available = resolved.available;
    this.args = ['--data-dir', opts.dataDir];
    if (opts.devPlaintext) this.args.push('--dev-plaintext');
    this.spawnFn =
      opts.spawnFn ??
      ((command, args) => nodeSpawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] }));
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs ?? 5000;
  }

  get ready(): boolean {
    return this._ready;
  }

  async start(): Promise<void> {
    if (!this.available) throw new Error('voxm binary not found');
    const child = this.spawnFn(this.command, this.args);
    this.child = child;
    child.stdout?.on('data', (chunk) => this.onData(chunk));
    child.on('exit', () => this.onExit());
    child.on('error', (err) => this.onExit(err));

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiter = null;
        reject(new Error('voxm handshake timeout'));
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
    if (!pending) return;
    this.pending.delete(id);
    if (msg.t === 'error') {
      pending.reject(new Error(msg.message ?? 'voxm error'));
      return;
    }
    pending.resolve(msg);
  }

  private onExit(err?: Error): void {
    this._ready = false;
    this.readyWaiter?.reject(err ?? new Error('voxm exited'));
    this.readyWaiter = null;
    for (const [, p] of this.pending) p.reject(err ?? new Error('voxm exited'));
    this.pending.clear();
    this.child = null;
  }

  private send(payload: Record<string, unknown>): void {
    this.child?.stdin?.write(JSON.stringify(payload) + '\n');
  }

  private request<T>(payload: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<T> {
    if (!this._ready || !this.child) return Promise.reject(new Error('voxm not ready'));
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        this.pending.delete(id);
        reject(new Error('aborted'));
      };
      this.pending.set(id, {
        resolve: (v) => {
          opts?.signal?.removeEventListener('abort', onAbort);
          resolve(v);
        },
        reject: (e) => {
          opts?.signal?.removeEventListener('abort', onAbort);
          reject(e);
        },
      });
      opts?.signal?.addEventListener('abort', onAbort, { once: true });
      this.send({ ...payload, id });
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
    await this.request<{}>({ t: 'delete', target: id });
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
  async exportMemory(userId?: string): Promise<{
    nodes: unknown[];
    edges: unknown[];
    truncated: boolean;
  }> {
    const resp = await this.request<{ nodes: unknown[]; edges: unknown[]; truncated: boolean }>({
      t: 'export',
      userId,
    });
    return { nodes: resp.nodes ?? [], edges: resp.edges ?? [], truncated: resp.truncated ?? false };
  }

  /** Import previously exported nodes and edges. Returns the count of nodes
   * written. Existing nodes with the same id are overwritten (WAL-safe). */
  async importMemory(nodes: unknown[], edges?: unknown[]): Promise<number> {
    const resp = await this.request<{ imported: number }>({
      t: 'import',
      nodes,
      edges: edges ?? [],
    });
    return resp.imported ?? 0;
  }

  /** Ask the engine to (re)build the code index for a workspace root. Not
   * part of the `MemoryClient` interface (callers only need `codeSearch`),
   * but this is how a workspace root ever gets indexed in the first place. */
  async indexWorkspace(workspaceId: string, root: string): Promise<number> {
    const resp = await this.request<{ indexed: number }>({
      t: 'index_workspace',
      workspaceId,
      root,
    });
    return resp.indexed ?? 0;
  }

  async enqueueWrite(job: MemoryWriteJob): Promise<void> {
    await this.request<{}>({ t: 'write', node: job.node, edges: job.edges ?? [] });
  }

  async forget(id: string): Promise<void> {
    await this.request<{}>({ t: 'forget', target: id });
  }

  async standingContext(scope: MemoryScope): Promise<MemorySearchHit[]> {
    const resp = await this.request<{ hits: MemorySearchHit[] }>({
      t: 'standing_context',
      scope,
    });
    return resp.hits ?? [];
  }

  async prefetch(input: { partial: string; epoch: number; scope: MemoryScope }): Promise<void> {
    await this.request<{}>({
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
    try {
      this.send({ t: 'shutdown' });
    } catch {
      // ignore — falling through to kill below either way
    }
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
