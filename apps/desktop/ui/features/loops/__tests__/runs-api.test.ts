import { expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));
vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('../../../platform/tauri/runtime.js', () => ({ isBrowserPreview: false }));

import { loopGet, LOOP_RUN_PAGE_LIMIT } from '../api/runs.js';
import { decodeLoopRunPage } from '../model/loop-run.js';

const run = {
  pursuitId: null, verdict: null, summary: null, id: 'run_1', loopId: 'loop_1', userId: 'user_1', organizationId: '', repositoryId: 'repo_1',
  attemptNo: 1, reseatCount: 2, trigger: 'schedule', threadId: 'thread_1', parentConversationId: null,
  phase: 'queued', outcome: null, briefSnapshot: 'Check dependencies.', maxRunSeconds: 3600,
  reportTimestampMs: 0, scheduledForMs: null, deadlineAtMs: null, startedAtMs: null, endedAtMs: null,
  version: 1, createdAtMs: 1, updatedAtMs: 2,
};

test('Loop detail reads bounded run history without decoding a goal record', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ runs: { items: [run], nextCursor: 'v1:1:run_1' } });
  const detail = await loopGet('loop_1', 'cursor_1');
  expect(mocks.invokeFinite).toHaveBeenCalledWith('loop_get', {
    loop_id: 'loop_1', run_cursor: 'cursor_1', run_limit: LOOP_RUN_PAGE_LIMIT,
  });
  expect(detail.runs).toEqual({ items: [run], nextCursor: 'v1:1:run_1' });
});

test('the Loop run decoder retains restart counts and rejects malformed rows', () => {
  expect(decodeLoopRunPage({ items: [run], nextCursor: null }).items[0]?.reseatCount).toBe(2);
  expect(() => decodeLoopRunPage({ items: [{ ...run, reseatCount: -1 }] })).toThrow('run.reseatCount');
  expect(() => decodeLoopRunPage({ items: [{ ...run, phase: 'unknown' }] })).toThrow('run.phase');
  expect(() => decodeLoopRunPage({ items: null })).toThrow('Run page has no items');
});

test('the Loop run decoder retains a waiting state and tolerates older rows that omit it', () => {
  const decode = (row: unknown) => decodeLoopRunPage({ items: [row], nextCursor: null }).items[0];
  expect(decode({ ...run, waitingOnPerson: true })?.waitingOnPerson).toBe(true);
  expect(decode({ ...run, waitingOnPerson: false })?.waitingOnPerson).toBe(false);
  expect(decode(run)?.waitingOnPerson).toBeUndefined();
  expect(() => decode({ ...run, waitingOnPerson: 'true' })).toThrow('run.waitingOnPerson');
});
