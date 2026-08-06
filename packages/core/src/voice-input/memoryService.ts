/**
 * VoiceInputMemoryService — desktop Hub API facade for local memory.
 *
 * The native shell has commands like `memory_get_stats`; this service is the
 * only Voice Input Host code allowed to translate those commands into `execm` calls and
 * memory events. It exists so Hub maintenance traffic never shares the
 * user-prompt route that starts a harness turn.
 */

import { ExecmClient } from '../memory/execmClient.js';
import type { VoiceMemoryEventKind } from './protocol.js';
import type {
  MemoryCreateInput,
  MemoryKind,
  MemoryListInput,
  MemoryPatch,
} from '../memory/types.js';

export interface MemoryStats {
  nodeCount: number;
  edgeCount: number;
  walBytes: number;
  snapshotBytes: number;
  codeIndexWorkspaces: number;
  queryCacheEntries: number;
  queryCacheHits: number;
  queryCacheMisses: number;
}

type MemoryApiStatus = 'ready' | 'disabled' | 'error';

const EMPTY_STATS: MemoryStats = {
  nodeCount: 0,
  edgeCount: 0,
  walBytes: 0,
  snapshotBytes: 0,
  codeIndexWorkspaces: 0,
  queryCacheEntries: 0,
  queryCacheHits: 0,
  queryCacheMisses: 0,
};

const MEMORY_KINDS = new Set<MemoryKind>(['trace', 'fact', 'episode', 'standing_context']);

function isMemoryKind(value: string): value is MemoryKind {
  return MEMORY_KINDS.has(value as MemoryKind);
}

export interface VoiceInputMemoryServiceOptions {
  /**
   * The current desktop conversation, supplied by the host boundary.
   *
   * Memory Hub traffic is independent from the retired coding session.  A
   * callback keeps this small service usable by the retained voice-input host
   * without importing the old VoxSession or Kernel.
   */
  sessionId: () => string;
  execm?: ExecmClient;
  emit: (kind: VoiceMemoryEventKind, payload: Record<string, unknown>) => void;
  diag: (message: string) => void;
}

export class VoiceInputMemoryService {
  constructor(private readonly opts: VoiceInputMemoryServiceOptions) {}

  private get status(): MemoryApiStatus {
    return this.opts.execm?.ready ? 'ready' : 'disabled';
  }

  private emit(kind: VoiceMemoryEventKind, payload: Record<string, unknown>): void {
    this.opts.emit(kind, payload);
  }

  async search(query: string, kind?: string): Promise<void> {
    const q = query.trim();
    if (q.length === 0) {
      this.emit('memory_result', { hits: [], status: this.status });
      return;
    }
    if (!this.opts.execm?.ready) {
      this.emit('memory_result', { hits: [], status: 'disabled' });
      return;
    }

    try {
      const filters = kind && isMemoryKind(kind) ? { kinds: [kind] } : undefined;
      const hits = await this.opts.execm.search({ query: q, filters, limit: 8 });
      this.emit('memory_result', { hits, status: 'ready' });
    } catch (err) {
      this.opts.diag(`memory_search failed: ${errorMessage(err)}`);
      this.emit('memory_result', { hits: [], status: 'error' });
    }
  }

  async get(id: string): Promise<void> {
    if (id.trim().length === 0) return;
    if (!this.opts.execm?.ready) {
      this.emit('memory_item', { node: null, status: 'disabled' });
      return;
    }

    try {
      this.emit('memory_item', { node: await this.opts.execm.get(id), status: 'ready' });
    } catch (err) {
      this.opts.diag(`memory_get failed: ${errorMessage(err)}`);
      this.emit('memory_item', { node: null, status: 'error' });
    }
  }

  async list(filters?: Record<string, unknown>, limit?: number, cursor?: string): Promise<void> {
    if (!this.opts.execm?.ready) {
      this.emit('memory_list', { nodes: [], status: 'disabled' });
      return;
    }

    try {
      const input: MemoryListInput = {
        filters: filters as MemoryListInput['filters'],
        limit,
        cursor,
      };
      const result = await this.opts.execm.list(input);
      this.emit('memory_list', { ...result, status: 'ready' });
    } catch (err) {
      this.opts.diag(`memory_list failed: ${errorMessage(err)}`);
      this.emit('memory_list', { nodes: [], status: 'error' });
    }
  }

  async create(node: Record<string, unknown>, edges?: Record<string, unknown>[]): Promise<void> {
    if (!this.opts.execm?.ready) {
      this.emit('memory_item', { node: null, status: 'disabled' });
      return;
    }

    try {
      const input: MemoryCreateInput = {
        node: node as MemoryCreateInput['node'],
        edges: edges as MemoryCreateInput['edges'],
      };
      const created = await this.opts.execm.create(input);
      this.emit('memory_item', { node: created, status: 'ready' });
      await this.emitChanged();
    } catch (err) {
      this.opts.diag(`memory_create failed: ${errorMessage(err)}`);
      this.emit('memory_item', { node: null, status: 'error' });
    }
  }

  async update(id: string, patch: Record<string, unknown>): Promise<void> {
    if (id.trim().length === 0) return;
    if (!this.opts.execm?.ready) {
      this.emit('memory_item', { node: null, status: 'disabled' });
      return;
    }

    try {
      const node = await this.opts.execm.update(id, patch as MemoryPatch);
      this.emit('memory_item', { node, status: 'ready' });
      await this.emitChanged();
    } catch (err) {
      this.opts.diag(`memory_update failed: ${errorMessage(err)}`);
      this.emit('memory_item', { node: null, status: 'error' });
    }
  }

  async delete(id: string): Promise<void> {
    if (id.trim().length === 0) return;
    if (!this.opts.execm?.ready) {
      this.emit('memory_changed', { nodeCount: 0, status: 'disabled' });
      return;
    }

    try {
      await this.opts.execm.delete(id);
      await this.emitChanged();
    } catch (err) {
      this.opts.diag(`memory_delete failed: ${errorMessage(err)}`);
      this.emit('memory_changed', { nodeCount: 0, status: 'error' });
    }
  }

  async setPinned(id: string, pinned: boolean): Promise<void> {
    if (id.trim().length === 0) return;
    if (!this.opts.execm?.ready) {
      this.emit('memory_item', { node: null, status: 'disabled' });
      return;
    }

    try {
      const node = await this.opts.execm.setPinned(id, pinned);
      this.emit('memory_item', { node, status: 'ready' });
      await this.emitChanged();
    } catch (err) {
      this.opts.diag(`memory_pin failed: ${errorMessage(err)}`);
      this.emit('memory_item', { node: null, status: 'error' });
    }
  }

  async forget(id: string): Promise<void> {
    if (id.trim().length === 0) return;
    if (!this.opts.execm?.ready) {
      this.emit('memory_changed', { nodeCount: 0, status: 'disabled' });
      return;
    }

    try {
      await this.opts.execm.forget(id);
      await this.emitChanged();
    } catch (err) {
      this.opts.diag(`memory_forget failed: ${errorMessage(err)}`);
      this.emit('memory_changed', { nodeCount: 0, status: 'error' });
    }
  }

  async getStats(): Promise<void> {
    if (!this.opts.execm?.ready) {
      this.emit('memory_stats', { stats: EMPTY_STATS, status: 'disabled' });
      return;
    }

    try {
      this.emit('memory_stats', { stats: await this.statsOrEmpty(), status: 'ready' });
    } catch (err) {
      this.opts.diag(`memory_get_stats failed: ${errorMessage(err)}`);
      this.emit('memory_stats', { stats: EMPTY_STATS, status: 'error' });
    }
  }

  private async statsOrEmpty(): Promise<MemoryStats> {
    if (!this.opts.execm?.ready) return EMPTY_STATS;
    return { ...EMPTY_STATS, ...(await this.opts.execm.stats()) };
  }

  private async emitChanged(): Promise<void> {
    const stats = await this.statsOrEmpty();
    this.emit('memory_changed', { nodeCount: stats.nodeCount, status: 'ready' });
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
