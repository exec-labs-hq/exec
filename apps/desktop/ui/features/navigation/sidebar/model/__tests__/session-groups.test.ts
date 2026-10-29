import { describe, expect, it } from 'vitest';

import type { SessionRow, SessionStatus } from '../../../../orchestration/model/sessions.js';
import { groupSessions } from '../session-groups.js';
import { popoverItems } from '../worktree-activity.js';

const rows = (...statuses: SessionStatus[]): SessionRow[] =>
  statuses.map((statusState, index) => ({
    id: `s${index}`,
    conversationId: `c${index}`,
    terminalSlotId: null,
    harnessId: 'codex',
    title: `Session ${index}`,
    roleLabel: 'Chat',
    isolation: 'shared',
    statusState,
    statusLabel: statusState,
  }));

const labels = (statuses: SessionStatus[]): string[] =>
  groupSessions(popoverItems(rows(...statuses))).map((group) => group.label);

describe('groupSessions', () => {
  it('shows nothing for no sessions', () => {
    expect(groupSessions([])).toEqual([]);
  });

  it('puts what needs the person first, then failures, then work in progress', () => {
    expect(labels(['idle', 'working', 'failed', 'needs_you'])).toEqual([
      'Needs you',
      'Failed',
      'In progress',
      'Idle',
    ]);
  });

  it('keeps working, waiting and starting sessions together as one in-progress group', () => {
    const groups = groupSessions(popoverItems(rows('waiting', 'working', 'starting')));
    expect(groups).toHaveLength(1);
    expect(groups[0]?.items.map((item) => item.title)).toEqual(['Session 0', 'Session 1', 'Session 2']);
  });

  it('leaves out empty groups and keeps the order the daemon sent within a group', () => {
    const groups = groupSessions(popoverItems(rows('done', 'done', 'stopped', 'queued')));
    expect(groups.map((group) => [group.label, group.items.length])).toEqual([
      ['Queued', 1],
      ['Done', 2],
      ['Stopped', 1],
    ]);
  });
});
