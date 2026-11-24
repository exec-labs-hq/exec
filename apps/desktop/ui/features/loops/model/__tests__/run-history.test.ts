import { describe, expect, test } from 'vitest';
import type { LoopRun } from '../loop-run.js';
import { filterRuns, formatElapsed, groupRunsByDay, runNeedsYou } from '../run-history.js';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const run = (id: string, patch: Partial<LoopRun> = {}): LoopRun => ({
  id, loopId: 'loop-1', pursuitId: id, verdict: null, summary: null, userId: 'u', organizationId: '', repositoryId: 'r',
  attemptNo: 1, reseatCount: 0, trigger: 'schedule', threadId: null, parentConversationId: null, phase: 'settled',
  outcome: 'succeeded', briefSnapshot: '', maxRunSeconds: 3600, reportTimestampMs: 0, scheduledForMs: null,
  deadlineAtMs: null, startedAtMs: at(2026, 5, 10), endedAtMs: at(2026, 5, 10), version: 1,
  createdAtMs: at(2026, 5, 10), updatedAtMs: at(2026, 5, 10), ...patch,
});

describe('run history', () => {
  test('only an explicit waiting state puts a Run in Needs you', () => {
    expect(runNeedsYou(run('timeout', { outcome: 'time_limit_exceeded', waitingOnPerson: true }))).toBe(true);
    expect(runNeedsYou(run('paused', { outcome: 'failed', waitingOnPerson: true }))).toBe(true);
    expect(runNeedsYou(run('resolved', { outcome: 'failed', verdict: 'blocked', waitingOnPerson: false }))).toBe(false);
    expect(runNeedsYou(run('legacy', { outcome: 'failed' }))).toBe(false);
    expect(runNeedsYou(run('finished'))).toBe(false);
  });

  test('the Needs you tab keeps order and the All tab returns a copy', () => {
    const runs = [
      run('a', { outcome: 'failed', waitingOnPerson: true }), run('b'),
      run('c', { outcome: 'time_limit_exceeded', waitingOnPerson: true }),
    ];
    expect(filterRuns(runs, 'needs_you').map((item) => item.id)).toEqual(['a', 'c']);
    const all = filterRuns(runs, 'all');
    expect(all).toEqual(runs);
    expect(all).not.toBe(runs);
  });

  test('groups by local day, labels Today and Yesterday, and keeps the given order', () => {
    const now = new Date(2026, 4, 10, 15);
    const groups = groupRunsByDay([
      run('t2', { startedAtMs: at(2026, 5, 10, 14) }),
      run('t1', { startedAtMs: at(2026, 5, 10, 9) }),
      run('y1', { startedAtMs: at(2026, 5, 9, 23) }),
      run('old', { startedAtMs: at(2025, 12, 30) }),
    ], now);
    expect(groups.map((group) => [group.label, group.runs.map((item) => item.id)])).toEqual([
      ['Today', ['t2', 't1']],
      ['Yesterday', ['y1']],
      [expect.stringContaining('2025'), ['old']],
    ]);
  });

  test('a Run that has not started yet sits on the day it was queued', () => {
    const [group] = groupRunsByDay([run('q', { startedAtMs: null, createdAtMs: at(2026, 5, 10, 8) })], new Date(2026, 4, 10, 15));
    expect(group?.label).toBe('Today');
  });

  test('formats elapsed time compactly and hides it until the Run has ended', () => {
    expect(formatElapsed(0, 42_000)).toBe('42s');
    expect(formatElapsed(0, 112_000)).toBe('1m 52s');
    expect(formatElapsed(0, 120_000)).toBe('2m');
    expect(formatElapsed(0, 3_900_000)).toBe('1h 5m');
    expect(formatElapsed(0, 7_200_000)).toBe('2h');
    expect(formatElapsed(1000, null)).toBeNull();
    expect(formatElapsed(null, 1000)).toBeNull();
    expect(formatElapsed(5000, 1000)).toBeNull();
  });
});
