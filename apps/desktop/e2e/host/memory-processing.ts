import type { ProcessingStatus } from '../../ui/features/memory/model/processing.js';
import type { TrajectoryRecord } from '../../ui/features/memory/model/types.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

export function registerMemoryProcessing(
  host: PlaywrightTauriHost,
  trajectories: readonly Pick<TrajectoryRecord, 'id' | 'title' | 'harness_id' | 'project_id'>[],
): ProcessingStatus {
  const now = host.state.nowSec;
  const status: ProcessingStatus = {
    items: [{
      id: 'job-1', trajectory_id: 'traj-1', kind: 'chat', title: 'Audit IPC timeouts',
      harness_id: 'codex', project_id: 'repo-1', state: 'failed', stage: 'writing',
      progress: { done: 0, total: 1 }, blocked_reason: 'Writer timed out', next_try_at: null, last_error_at: now - 120,
    }],
    recent: [], counts: { running: 0, queued: 0, blocked: 0, failed: 1 }, backlog_remaining: 0,
    writer: { harness_id: 'codex', model: 'gpt-5.2-codex' }, lessons_today: { used: 1, limit: 10 },
  };
  const recount = () => {
    status.counts = { running: 0, queued: 0, blocked: 0, failed: 0 };
    for (const item of status.items) status.counts[item.state] += 1;
  };
  const retryable = (state: string) => state === 'failed' || state === 'blocked';
  host.registerHandler('memory_processing_status', async () => status);
  host.registerHandler('memory_processing_retry', async (args) => {
    // Native control.rs only reschedules failed/blocked curation jobs, retaining checkpoint/error history.
    for (const item of status.items) {
      if (item.kind !== 'chat' || !retryable(item.state) || (args.job_id && args.job_id !== item.id)) continue;
      item.state = 'queued'; item.blocked_reason = null; item.next_try_at = now;
    }
    recount();
    return { accepted: true };
  });
  host.registerHandler('memory_processing_dismiss', async (args) => {
    status.items = status.items.filter((item) => !(item.id === args.job_id && item.kind === 'chat' && retryable(item.state)));
    recount();
    return { accepted: true };
  });
  host.registerHandler('memory_trajectory_process', async (args) => {
    const trajectory = trajectories.find((candidate) => candidate.id === args.trajectory_id);
    if (!trajectory) throw { code: 'not_found', message: 'Chat not found', retryable: false };
    // enqueue_curation coalesces queued/running/blocked jobs; failed jobs remain separate history.
    if (!status.items.some((item) => item.trajectory_id === trajectory.id && item.state !== 'failed')) {
      status.items.push({
        id: `job-process-${status.items.length + 1}`, trajectory_id: trajectory.id, kind: 'chat',
        title: trajectory.title ?? 'Chat', harness_id: trajectory.harness_id, project_id: trajectory.project_id,
        state: 'queued', stage: null, progress: null, blocked_reason: null, next_try_at: 0, last_error_at: null,
      });
      recount();
    }
    return { accepted: true };
  });
  return status;
}
