/**
 * The single status icon a worktree row reports, from the real session counts.
 *
 * One rule, in priority order: a session that needs you, then any work going on
 * or waiting its turn, then a failure you have not opened, then a pause, then a
 * quiet ring when sessions exist at all. A workspace with no sessions shows no
 * icon. Opening the workspace changes none of this: only the sessions do.
 */
import type { SessionCounts } from '../../../orchestration/model/sessions.js';

export type WorktreeStatusState = 'needs_you' | 'working' | 'failed' | 'paused' | 'idle';

export interface WorktreeStatus {
  state: WorktreeStatusState;
  /** Tooltip line 1. */
  label: string;
  /** Tooltip line 2: the non-zero counts, in priority order. */
  detail: string;
}

const LABEL: Readonly<Record<WorktreeStatusState, string>> = {
  needs_you: 'Needs you',
  working: 'Working',
  failed: 'Failed',
  paused: 'Paused',
  idle: 'Idle',
};

/** `8 working - 142 waiting`, only what is not zero. */
export function countsDetail(counts: SessionCounts): string {
  return [
    [counts.needsYou, 'needs you'],
    [counts.working, 'working'],
    [counts.waiting, 'waiting'],
    [counts.failedUnseen, 'failed'],
    [counts.paused, 'paused'],
    [counts.idle, 'idle'],
  ]
    .filter(([count]) => (count as number) > 0)
    .map(([count, word]) => `${count} ${word}`)
    .join(' - ');
}

export function worktreeIcon(counts: SessionCounts): WorktreeStatus | null {
  const state = iconState(counts);
  return state ? { state, label: LABEL[state], detail: countsDetail(counts) } : null;
}

function iconState(counts: SessionCounts): WorktreeStatusState | null {
  if (counts.needsYou > 0) return 'needs_you';
  if (counts.working > 0 || counts.waiting > 0) return 'working';
  if (counts.failedUnseen > 0) return 'failed';
  if (counts.paused > 0) return 'paused';
  return counts.total > 0 ? 'idle' : null;
}
