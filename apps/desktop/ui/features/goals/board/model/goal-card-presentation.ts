import type { DisplayGoalBoardItem, GoalLane } from '../../model/goal-board.js';

export interface GoalLiveLine {
  primary: string;
  secondary: string | null;
  action: 'continue' | 'review' | null;
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'error';
}

export function goalOriginLabel(item: DisplayGoalBoardItem): string {
  if (item.goal.origin !== 'schedule') return item.goal.origin;
  const cadence = item.schedule?.cadenceLabel.trim().toLowerCase() ?? '';
  if (cadence.startsWith('daily')) return 'daily';
  if (cadence.startsWith('weekly')) return 'weekly';
  return 'schedule';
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
    return { primary: 'Ready for review', secondary: null, action: item.isLocal === false ? null : 'review', tone: 'success' };
  }
  if (run.phase === 'running') {
    const workers = item.isLocal === false ? null : item.localWorkers;
    if (workers) {
      return {
        primary: `${workers.working} working`,
        secondary: workers.queued > 0 ? `${workers.queued} queued` : null,
        action: null,
        tone: 'accent',
      };
    }
    return { primary: 'Running', secondary: null, action: null, tone: 'accent' };
  }
  if (run.phase === 'settled') {
    if (run.outcome === 'succeeded') return { primary: 'Finished', secondary: null, action: null, tone: 'success' };
    return { primary: `Run ${run.attemptNo} failed`, secondary: null, action: null, tone: 'error' };
  }
  return { primary: 'Planning', secondary: null, action: null, tone: 'neutral' };
}

export function goalLaneTone(lane: GoalLane): GoalLiveLine['tone'] {
  switch (lane) {
    case 'needs_you': return 'warning';
    case 'running': return 'accent';
    case 'review':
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
