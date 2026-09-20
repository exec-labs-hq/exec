import type { StatusDotVariant } from '@astryxdesign/core/StatusDot';
import type { GoalTabRun, GoalTabWorkerLiveness } from '../model/goal-tab.js';

export function runStateMeta(run: GoalTabRun): { label: string; tone: StatusDotVariant } {
  if (run.phase === 'settled') {
    if (run.outcome === 'succeeded') return { label: 'Settled', tone: 'success' };
    if (run.outcome === 'stopped') return { label: 'Stopped', tone: 'neutral' };
    return { label: 'Needs attention', tone: 'error' };
  }
  switch (run.phase) {
    case 'planning': return { label: 'Planning', tone: 'neutral' };
    case 'preparing': return { label: 'Preparing', tone: 'accent' };
    case 'running': return { label: 'Live', tone: 'accent' };
    case 'needs_human': return { label: 'Needs you', tone: 'warning' };
    case 'review': return { label: 'Ready for review', tone: 'success' };
  }
}

export function workerStateMeta(liveness: GoalTabWorkerLiveness): { label: string; tone: StatusDotVariant } {
  switch (liveness) {
    case 'queued': return { label: 'Queued', tone: 'neutral' };
    case 'starting': return { label: 'Starting', tone: 'accent' };
    case 'working': return { label: 'Working', tone: 'accent' };
    case 'needs_parent': return { label: 'Needs review', tone: 'warning' };
    case 'quiet': return { label: 'No recent update', tone: 'neutral' };
    case 'ready': return { label: 'Ready to review', tone: 'success' };
    case 'stopped': return { label: 'Stopped', tone: 'neutral' };
    case 'failed': return { label: 'Stopped', tone: 'error' };
  }
}

export function relativeRunAge(timestampMs: number, nowMs = Date.now()): string {
  const elapsed = Math.max(0, nowMs - timestampMs);
  if (elapsed < 60_000) return 'now';
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const date = new Date(timestampMs);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
