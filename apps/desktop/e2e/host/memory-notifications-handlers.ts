import { registerMemoryNoteHandlers } from './memory-notes-handlers.js';
import { registerMemoryProcessing } from './memory-processing.js';
import { registerMemorySync } from './memory-sync.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

const SETTINGS_VERSION = 1;

export function registerMemoryAndNotificationsHandlers(host: PlaywrightTauriHost): void {
  registerMemoryNoteHandlers(host);
  const { memory, notifications } = host.state;
  const nowSec = host.state.nowSec;

  const candidatesList = [structuredClone(memory.candidateDetail.candidate)];
  const trajectoriesList = [structuredClone(memory.trajectoryDetail.trajectory!)];
  const sourcesList = [{
    id: 'src-codex', harness_id: 'codex', display_name: 'Codex CLI', enabled: true,
    content_level: 'tools_and_output' as const, status: 'healthy' as const, coverage: 'complete' as const,
    diagnostic_code: null,
    capabilities: {
      can_capture_future: true, can_import_history: true, can_choose_content_level: true,
      can_refresh: true, can_remove_imported_data: true, can_configure_mcp: true,
    },
    discovered_count: 14, imported_count: 14, stored_bytes: 4096, last_checked_at: nowSec - 60,
    mcp_tools: { state: 'configured' as const },
  }];
  let memorySettings = {
    version: SETTINGS_VERSION, agent_session_write_cap: 5, lessons_per_day: 10,
    writer_route: { candidates: [{ interface_mode: 'managed' as const, harness_id: 'codex', model_id: 'gpt-5.2-codex', model_effort: 'high' }] },
  };
  const processing = registerMemoryProcessing(host, trajectoriesList);
  processing.set('traj-1', 'couldnt_finish', { reason: 'bad_output' });
  const sync = registerMemorySync(host, sourcesList);

  const memoriesList = memory.notes;
  host.registerHandler('memory_overview', async () => ({
    ...memory.overview, sync_state: sync.getStatus(),
    active_memory_count: memoriesList.filter((m) => m.status === 'active').length,
    pending_candidate_count: candidatesList.filter((c) => c.status === 'pending').length,
    total_trajectory_count: trajectoriesList.length,
    total_stored_bytes: sourcesList.reduce((sum, source) => sum + source.stored_bytes, 0),
  }));
  host.registerHandler('memory_project_list', async () => [{
    project_id: 'repo-1', scope_aliases: ['repo-1'], display_name: 'exec-monorepo',
    memory_count: memoriesList.length, candidate_count: candidatesList.length,
    trajectory_count: trajectoriesList.length, processing_count: processing.status(null).chats.length,
  }]);
  host.registerHandler('memory_candidate_list', async (args) => ({
    candidates: candidatesList.filter((c) => !args?.status || c.status === args.status), next_cursor: null,
  }));
  host.registerHandler('memory_candidate_get', async (args) => ({
    candidate: candidatesList.find((c) => c.id === args.candidate_id) ?? candidatesList[0]!,
    evidence: memory.candidateDetail.evidence,
  }));
  host.registerHandler('memory_candidate_update', async (args) => {
    const cand = candidatesList.find((c) => c.id === args.candidate_id) ?? candidatesList[0]!;
    cand.title = String(args.title ?? cand.title); cand.body = String(args.body ?? cand.body);
    return cand;
  });
  host.registerHandler('memory_candidate_approve', async (args) => {
    const cand = candidatesList.find((c) => c.id === args.candidate_id) ?? candidatesList[0]!;
    (cand as any).status = 'approved';
    return host.invoke('console', 'memory_create', {
      operation_id: args.operation_id ?? 'op-approve', title: args.title ?? cand.title,
      body: args.body ?? cand.body, labels: cand.labels,
      scope_kind: args.scope_kind ?? cand.scope_kind, scope_id: args.scope_id ?? cand.scope_id,
    });
  });
  host.registerHandler('memory_candidate_dismiss', async (args) => {
    const cand = candidatesList.find((c) => c.id === args.candidate_id);
    if (cand) (cand as any).status = 'dismissed';
    return { dismissed: true };
  });

  host.registerHandler('memory_trajectory_list', async () => ({
    trajectories: trajectoriesList.map((trajectory) => ({ ...trajectory, processing: processing.get(trajectory.id) })),
    next_cursor: null,
  }));
  host.registerHandler('memory_trajectory_get', async (args) => {
    if (!trajectoriesList.some((trajectory) => trajectory.id === args.trajectory_id)) {
      throw { code: 'not_found', message: 'Trajectory not found', retryable: false };
    }
    const { trajectory } = memory.trajectoryDetail;
    return { ...memory.trajectoryDetail, trajectory: { ...trajectory!, processing: processing.get(trajectory!.id) } };
  });

  host.registerHandler('memory_source_list', async () => sourcesList);
  host.registerHandler('memory_source_configure', async (args) => {
    const src = sourcesList.find((s) => s.id === args.source_id) ?? sourcesList[0]!;
    if (typeof args.enabled === 'boolean') src.enabled = args.enabled;
    if (typeof args.content_level === 'string') (src as any).content_level = args.content_level;
    return src;
  });
  host.registerHandler('memory_source_refresh', async (args) => {
    sync.enqueue(String(args.source_id), 'manual_refresh');
    const source = sourcesList.find((candidate) => candidate.id === args.source_id);
    if (!source) throw { code: 'not_found', message: 'Source not found', retryable: false };
    return source;
  });
  host.registerHandler('memory_source_data_delete', async (args) => {
    const src = sourcesList.find((s) => s.id === args.source_id);
    if (src) {
      src.imported_count = 0; src.stored_bytes = 0;
      // Native queries_source::delete_source_data removes trajectories by harness, retaining notes.
      for (let index = trajectoriesList.length - 1; index >= 0; index -= 1) {
        if (trajectoriesList[index]!.harness_id === src.harness_id) trajectoriesList.splice(index, 1);
      }
    }
    return { purged: true };
  });
  host.registerHandler('memory_source_mcp_configure', async (args) => ({ status: 'configured', source_id: String(args.source_id ?? 'src-codex'), details: 'MCP configured.' }));

  host.registerHandler('memory_reindex_start', async () => ({ reindexing: true }));

  host.registerHandler('memory_settings_get', async () => memorySettings);
  host.registerHandler('memory_settings_update', async (args) => {
    // Schema version is fixed (SETTINGS_VERSION = 1); a patch never changes it.
    memorySettings = { ...memorySettings, ...(args.patch as Record<string, any>), version: SETTINGS_VERSION };
    return memorySettings;
  });
  host.registerHandler('exec_list_notifications', async () => notifications.records);
  host.registerHandler('exec_notification_summary', async () => ({
    unread: notifications.records.filter((r) => r.readAtMs === null && r.resolvedAtMs === null).length,
    openBySource: notifications.summary.openBySource,
  }));
  host.registerHandler('exec_mark_notifications_read', async (args) => {
    const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
    for (const row of notifications.records) if (ids.length === 0 || ids.includes(row.id)) (row as any).readAtMs = host.state.nowMs;
    await host.emit('exec://notifications-changed', {});
  });
  host.registerHandler('exec_dismiss_notification', async (args) => {
    notifications.records = notifications.records.filter((r) => r.id !== args.id);
    await host.emit('exec://notifications-changed', {});
  });
  host.registerHandler('exec_reconcile_notifications', async () => undefined);
  // Native answers a personal chat with the Task thread `chatId` and the `conversationId` the UI opens.
  host.registerHandler('exec_resolve_notification_target', async (args) => args.notification_id === 'notif-personal'
    ? { kind: 'personal_chat', chatId: 'chat-thread', conversationId: 'chat-conversation' }
    : { kind: 'loop_run', loopId: 'loop-1', runId: 'run-1' });
  host.registerHandler('take_notification_activation', async () => {
    // Native returns Option<String>; useNotificationOpener ignores anything but a string.
    const id = notifications.pendingActivationId;
    notifications.pendingActivationId = null;
    return id;
  });
}
