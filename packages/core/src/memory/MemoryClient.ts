/**
 * MemoryClient — the core-side seam to the local memory engine (`execm`).
 *
 * Kept as a small async interface so the kernel never depends on how memory is
 * actually implemented: today `NullMemoryClient` (always-empty, always-fast)
 * and `ExecmClient` (the real Rust local-memory process, `packages/memory/execm`) both satisfy it.
 * Every method must be safe to call speculatively — callers `.catch(() => [])`
 * rather than let a memory outage break a voice turn (see Kernel/ContextBuilder).
 */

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

export interface MemoryClient {
  search(input: MemorySearchInput, opts?: { signal?: AbortSignal }): Promise<MemorySearchHit[]>;
  open(input: { ref: string; maxBytes?: number }, opts?: { signal?: AbortSignal }): Promise<string>;
  get(id: string): Promise<MemoryNode | null>;
  list(input: MemoryListInput): Promise<MemoryListResult>;
  create(input: MemoryCreateInput): Promise<MemoryNode>;
  update(id: string, patch: MemoryPatch): Promise<MemoryNode>;
  delete(id: string): Promise<void>;
  setPinned(id: string, pinned: boolean): Promise<MemoryNode>;
  codeSearch(input: CodeSearchInput, opts?: { signal?: AbortSignal }): Promise<CodeRef[]>;
  enqueueWrite(job: MemoryWriteJob): Promise<void>;
  forget(id: string): Promise<void>;
  standingContext(scope: MemoryScope): Promise<MemorySearchHit[]>;
  prefetch(input: { partial: string; epoch: number; scope: MemoryScope }): Promise<void>;
  consumePrefetch(input: {
    finalText: string;
    epoch: number;
    scope: MemoryScope;
  }): Promise<MemorySearchHit[]>;
  /** True once the underlying engine is ready to answer non-empty results.
   * `NullMemoryClient` is always "ready" (it just has nothing to say). */
  readonly ready: boolean;
  /** Best-effort shutdown; must never throw. */
  close(): Promise<void>;
}

/**
 * Safe default adapter: every call resolves immediately with an empty/no-op
 * result. This is what boots the agent when `execm` is disabled or missing —
 * the product contract (feature spec "Migration / Compatibility") requires
 * Exec to run with bounded context and empty memory results, never to block
 * or crash because memory is unavailable.
 */
export class NullMemoryClient implements MemoryClient {
  readonly ready = true;

  async search(): Promise<MemorySearchHit[]> {
    return [];
  }

  async open(): Promise<string> {
    return '';
  }

  async codeSearch(): Promise<CodeRef[]> {
    return [];
  }

  async get(): Promise<MemoryNode | null> {
    return null;
  }

  async list(): Promise<MemoryListResult> {
    return { nodes: [] };
  }

  async create(): Promise<MemoryNode> {
    throw new Error('memory disabled');
  }

  async update(): Promise<MemoryNode> {
    throw new Error('memory disabled');
  }

  async delete(): Promise<void> {}

  async setPinned(): Promise<MemoryNode> {
    throw new Error('memory disabled');
  }

  async enqueueWrite(): Promise<void> {}

  async forget(): Promise<void> {}

  async standingContext(): Promise<MemorySearchHit[]> {
    return [];
  }

  async prefetch(): Promise<void> {}

  async consumePrefetch(): Promise<MemorySearchHit[]> {
    return [];
  }

  async close(): Promise<void> {}
}
