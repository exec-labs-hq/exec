import type { AggregateSyncStatus } from '../../ui/features/memory/model/types.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

/** Manual sync enqueues reconcile_source work; it does not synchronously import events. */
export function registerMemorySync(host: PlaywrightTauriHost, sources: readonly { id: string; harness_id: string; enabled: boolean }[]) {
  const status: AggregateSyncStatus = structuredClone(host.state.memory.overview.sync_state!);
  const recount = () => {
    status.active_sources_count = status.sources.filter((source) => ['running', 'leased'].includes(source.status)).length;
    status.queued_sources_count = status.sources.filter((source) => ['queued', 'retry_wait'].includes(source.status)).length;
    status.completed_sources_count = status.sources.filter((source) => source.status === 'complete').length;
    status.failed_sources_count = status.sources.filter((source) => source.status === 'failed').length;
    status.is_syncing = status.active_sources_count + status.queued_sources_count > 0;
  };
  const enqueue = (id: string, reason: string) => {
    const pending = status.sources.find((source) => source.source_id === id
      && ['queued', 'running', 'leased', 'retry_wait'].includes(source.status));
    if (pending) {
      pending.reason = reason; pending.updated_at = host.state.nowSec;
    } else {
      status.sources = status.sources.filter((source) => source.source_id !== id);
      status.sources.push({
        source_id: id, harness_id: sources.find((source) => source.id === id)?.harness_id ?? '', status: 'queued', reason,
        completed_units: null, total_units: null, diagnostic_code: null, updated_at: host.state.nowSec,
      });
    }
    recount();
  };
  host.registerHandler('memory_sync_start', async (args) => {
    const ids = typeof args.source_id === 'string' ? [args.source_id] : sources.filter((source) => source.enabled).map((source) => source.id);
    for (const id of ids) enqueue(id, args.source_id ? 'manual_sync_now' : 'manual_sync_all_now');
    return status;
  });
  const cancel = (sourceId?: unknown) => {
    for (const source of status.sources) {
      if ((!sourceId || sourceId === source.source_id) && ['queued', 'running', 'leased', 'retry_wait'].includes(source.status)) {
        source.status = 'cancelled'; source.updated_at = host.state.nowSec;
      }
    }
    recount();
  };
  host.registerHandler('memory_sync_cancel', async (args) => {
    cancel(args.source_id);
    return status;
  });
  host.registerHandler('memory_sync_status', async () => status);
  host.registerHandler('memory_import_start', async (args) => {
    const id = String(args.source_id);
    enqueue(id, 'manual_import');
    return { source_id: id, phase: 'queued', completed_units: 0, total_units: null, is_terminal: false, error: null };
  });
  host.registerHandler('memory_import_status', async (args) => {
    const source = status.sources.find((candidate) => candidate.source_id === args.source_id);
    return {
      source_id: String(args.source_id), phase: source?.status ?? 'idle',
      completed_units: source?.completed_units ?? null, total_units: source?.total_units ?? null,
      is_terminal: !source || ['complete', 'failed', 'cancelled'].includes(source.status),
      error: source && ['failed', 'retry_wait'].includes(source.status) ? source.diagnostic_code : null,
    };
  });
  host.registerHandler('memory_import_cancel', async (args) => {
    cancel(args.source_id);
    return { source_id: String(args.source_id), phase: 'cancelled', completed_units: null, total_units: null, is_terminal: true, error: null };
  });
  return { getStatus: () => status, enqueue };
}
