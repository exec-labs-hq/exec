import type { WorktreeStatus } from '../../../navigation/sidebar/SidebarStatusIcon.js';
import type { DisplayGoalBoardItem, GoalLane } from '../../model/goal-board.js';

export interface GoalLiveLine {
  primary: string;
  secondary: string | null;
  action: 'continue' | 'review' | null;
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'error';
}

export function goalOriginLabel(item: DisplayGoalBoardItem): string {
  if (item.goal.origin === 'plan') return 'imported';
  if (item.goal.origin !== 'schedule') return item.goal.origin;
  const cadence = item.schedule?.cadenceLabel.trim().toLowerCase() ?? '';
  if (cadence.startsWith('daily')) return 'daily';
  if (cadence.startsWith('weekly')) return 'weekly';
  return 'schedule';
}

export function goalOriginBadgeText(item: DisplayGoalBoardItem): string {
  if (item.goal.origin === 'chat') return 'Chat';
  if (item.goal.origin === 'plan') return 'Imported';
  const cadence = item.schedule?.cadenceLabel.trim().toLowerCase() ?? '';
  if (cadence.startsWith('daily')) return 'Daily';
  if (cadence.startsWith('weekly')) return 'Weekly';
  return 'Scheduled';
}

export function goalLiveLine(item: DisplayGoalBoardItem): GoalLiveLine | null {
  const run = item.latestRun;
  if (!run) return null;
  if (item.isLocal === false && run.phase === 'running') {
    return {
      primary: `Running on ${item.ownerDisplayName}'s machine`,
      secondary: null,
      action: null,
      tone: 'accent',
    };
  }
  if (run.phase === 'needs_human') {
    return { primary: 'Paused - needs you', secondary: null, action: item.isLocal === false ? null : 'continue', tone: 'warning' };
  }
  if (run.phase === 'review') {
    return { primary: 'Needs approval', secondary: null, action: item.isLocal === false ? null : 'continue', tone: 'warning' };
  }
  if (run.phase === 'running') {
    const workers = item.isLocal === false ? null : item.localWorkers;
    if (workers && workers.working > 0) {
      return {
        primary: workers.working === 1 ? '1 active worker' : `${workers.working} active workers`,
        secondary: workers.queued > 0 ? `${workers.queued} queued` : null,
        action: null,
        tone: 'accent',
      };
    }
    return { primary: 'Running', secondary: null, action: null, tone: 'accent' };
  }
  if (run.phase === 'settled') {
    if (run.outcome === 'succeeded') return { primary: 'Completed', secondary: null, action: null, tone: 'success' };
    return { primary: `Run ${run.attemptNo} failed`, secondary: null, action: null, tone: 'error' };
  }
  return { primary: 'Scheduled', secondary: null, action: null, tone: 'neutral' };
}

export function goalLaneTone(lane: GoalLane): GoalLiveLine['tone'] {
  switch (lane) {
    case 'needs_you': return 'warning';
    case 'running': return 'accent';
    case 'done': return 'success';
    default: return 'neutral';
  }
}

export function relativeGoalAge(updatedAtMs: number, nowMs = Date.now()): string {
  const elapsed = Math.max(0, nowMs - updatedAtMs);
  if (elapsed < 60_000) return 'now';
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function deriveGoalStatus(item: DisplayGoalBoardItem): WorktreeStatus {
  const run = item.latestRun;
  if (run) {
    if (run.phase === 'needs_human' || run.phase === 'review' || run.outcome === 'failed' || run.outcome === 'time_limit_exceeded') {
      return { state: 'attention', label: 'Needs attention' };
    }
    if (run.phase === 'running' || run.phase === 'preparing' || run.phase === 'planning') {
      return { state: 'working', label: 'Working' };
    }
    if (run.outcome === 'stopped') {
      return { state: 'parked', label: 'Stopped' };
    }
    if (run.phase === 'settled' && run.outcome === 'succeeded') {
      return { state: 'ready', label: 'Completed' };
    }
  }
  switch (item.lane) {
    case 'running':
      return { state: 'working', label: 'Working' };
    case 'needs_you':
      return { state: 'attention', label: 'Needs attention' };
    case 'done':
      return { state: 'ready', label: 'Completed' };
    case 'scheduled':
    default:
      return { state: 'queued', label: 'Scheduled' };
  }
}
