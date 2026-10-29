import { describe, expect, it } from 'vitest';

import { EMPTY_SESSIONS, type SessionCounts } from '../../../../orchestration/model/sessions.js';
import { countsDetail, worktreeIcon } from '../worktree-icon.js';

const counts = (over: Partial<SessionCounts>): SessionCounts => ({ ...EMPTY_SESSIONS.counts, ...over });

describe('worktreeIcon', () => {
  it('shows no icon for a workspace with no sessions', () => {
    expect(worktreeIcon(counts({}))).toBeNull();
  });

  it('icon_spinner_when_plain_chat_working', () => {
    expect(worktreeIcon(counts({ working: 1, total: 1 }))?.state).toBe('working');
  });

  it('icon_needs_you_above_working', () => {
    expect(worktreeIcon(counts({ needsYou: 1, working: 3, total: 4 }))?.state).toBe('needs_you');
  });

  it('icon_working_above_failed', () => {
    expect(worktreeIcon(counts({ working: 1, failedUnseen: 1, total: 2 }))?.state).toBe('working');
  });

  it('icon_waiting_counts_as_working', () => {
    const status = worktreeIcon(counts({ waiting: 142, total: 142 }));
    expect(status?.state).toBe('working');
    expect(status?.detail).toBe('142 waiting');
  });

  it('icon_failed_clears_after_session_opened', () => {
    expect(worktreeIcon(counts({ failedUnseen: 1, idle: 1, total: 2 }))).toMatchObject({ state: 'failed', label: 'Failed' });
    // The daemon stops counting the failure once that session was opened.
    expect(worktreeIcon(counts({ failedUnseen: 0, idle: 1, total: 2 }))?.state).toBe('idle');
  });

  it('shows pause bars, then a quiet ring, in order', () => {
    expect(worktreeIcon(counts({ paused: 1, idle: 2, total: 3 }))?.state).toBe('paused');
    expect(worktreeIcon(counts({ idle: 2, total: 2 }))).toMatchObject({ state: 'idle', label: 'Idle' });
  });

  it('lists only the non-zero counts on the tooltip second line', () => {
    expect(countsDetail(counts({ working: 8, waiting: 142, total: 150 }))).toBe('8 working - 142 waiting');
    expect(countsDetail(counts({ working: 1, failedUnseen: 1, total: 2 }))).toBe('1 working - 1 failed');
  });
});
