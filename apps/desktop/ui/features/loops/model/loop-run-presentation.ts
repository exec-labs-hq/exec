import type { LoopRun } from './contracts.js';
import { formatDuration } from './loop-time-formatters.js';

const REASONS: Record<string, string> = {
  loop_paused: 'This Loop is paused', project_unavailable: 'This Project is not available on this computer',
  run_still_active: 'Waiting for the current Run of this Loop', run_already_queued: 'Waiting for the current Run of this Loop',
  project_at_capacity: 'Waiting for Project capacity', host_at_capacity: 'Waiting for capacity on this computer',
  project_queue_full: 'Too many Runs are already waiting for this Project', host_queue_full: 'Too many Runs are already waiting on this computer',
  workspace_busy: 'Waiting for the workspace to be free', workspace_has_unsaved_work: "The last Run left unsaved changes in this Loop's workspace",
  insufficient_disk_space: 'There is not enough free disk space to prepare a workspace', workspace_status_failed: 'The workspace could not be checked',
  workspace_reset_failed: 'The workspace could not be prepared for this Run', nonexistent_local_time: 'That local time did not exist on this date',
  exec_unavailable: 'Exec was unavailable at that time', exec_not_running: 'Exec was unavailable at that time',
  already_admitted: 'Already running', admitted: 'Started', loop_deleted: 'The Loop was deleted', stopped_by_person: 'Canceled',
  time_limit_reached: 'Reached its time limit', setup_attempts_exhausted: 'The workspace could not be prepared',
  workspace_creation_failed: 'The workspace could not be prepared', workspace_repair_required: 'The workspace folder needs attention',
  filesystem_permission_required: 'Exec needs permission to write here', storage_folder_unavailable: 'Exec could not reach its storage folder',
  claim_lost: 'Preparation restarted', report_write_failed: 'The report could not be written',
};

export function reasonText(code: string | null | undefined): string | null {
  if (!code) return null;
  return REASONS[code] ?? 'This Run needs a look';
}

export function runRecovery(run: LoopRun): { headline: string; detail: string } | null {
  switch (run.status) {
    case 'blocked':
      return { headline: reasonText(run.reasonCode) ?? 'This Run needs a look', detail: 'Its workspace and report are kept. Retry once it is resolved.' };
    case 'failed':
      return { headline: 'Could not start', detail: reasonText(run.reasonCode) ?? 'This Run could not prepare its workspace.' };
    case 'time_limit_exceeded':
      return { headline: 'Time limit exceeded', detail: `This Run reached its ${formatDuration(run.maxRunSeconds)} limit. Its workspace and report are still available.` };
    default:
      return null;
  }
}
