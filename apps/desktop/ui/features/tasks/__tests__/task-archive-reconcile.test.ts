import { afterEach, expect, test, vi } from 'vitest';
import { archiveOutcomeUnknown, reconcileArchive } from '../runtime/task-archive-reconcile.js';

const loadTasks = vi.hoisted(() => vi.fn());
const loadArchivedTasks = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/harness/tasks.js', () => ({ loadTasks, loadArchivedTasks }));
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

const previous = { conversationId: 'old', updatedAt: 1 } as never;
const fullActivePage = { scopeId: 'account', nextCursor: 'more', tasks: [{ conversationId: 'new', updatedAt: 900 }] };
const archived = (rows: object[], scopeId = 'account') => ({ scopeId, nextCursor: null, tasks: rows });

async function run(ms = 60_000) {
  const result = reconcileArchive({ conversationId: 'old', previous, scopeId: 'account', isCurrent: () => true });
  await vi.advanceTimersByTimeAsync(ms);
  return result;
}

test('an old task outside the first active page is committed by its archived marker', async () => {
  vi.useFakeTimers();
  loadTasks.mockResolvedValue(fullActivePage);
  loadArchivedTasks.mockResolvedValue(archived([{ conversationId: 'old', updatedAt: 1, archivedAt: 5_000 }]));
  expect(await run()).toBe('committed');
  expect(loadArchivedTasks).toHaveBeenCalledOnce();
});

test('an archived row without a valid marker, or in another account, proves nothing', async () => {
  vi.useFakeTimers();
  loadTasks.mockResolvedValue(fullActivePage);
  loadArchivedTasks.mockResolvedValueOnce(archived([{ conversationId: 'old', updatedAt: 1, archivedAt: null }]))
    .mockResolvedValueOnce(archived([{ conversationId: 'old', updatedAt: 1 }]))
    .mockResolvedValueOnce(archived([{ conversationId: 'old', updatedAt: 1, archivedAt: 0 }]))
    .mockResolvedValue(archived([{ conversationId: 'old', updatedAt: 1, archivedAt: 5 }], 'other'));
  expect(await run()).toBe('unproven');
});

test('an absent archived row proves nothing', async () => {
  vi.useFakeTimers();
  loadTasks.mockResolvedValue(fullActivePage);
  loadArchivedTasks.mockResolvedValue(archived([]));
  expect(await run()).toBe('unproven');
});

test('a stuck archived read ends at the deadline without a second read', async () => {
  vi.useFakeTimers();
  loadTasks.mockResolvedValue(fullActivePage);
  loadArchivedTasks.mockImplementation(() => new Promise(() => {}));
  const started = Date.now();
  const result = reconcileArchive({ conversationId: 'old', previous, scopeId: 'account', isCurrent: () => true });
  await vi.advanceTimersByTimeAsync(41_000);
  expect(await result).toBe('unproven');
  expect(loadArchivedTasks).toHaveBeenCalledOnce();
  expect(Date.now() - started).toBeLessThanOrEqual(41_000);
});

test('a scope change while the archived read is in flight makes the marker inert', async () => {
  vi.useFakeTimers();
  let current = true;
  loadTasks.mockResolvedValue(fullActivePage);
  loadArchivedTasks.mockImplementation(async () => {
    current = false;
    return archived([{ conversationId: 'old', updatedAt: 1, archivedAt: 5_000 }]);
  });
  const result = reconcileArchive({ conversationId: 'old', previous, scopeId: 'account', isCurrent: () => current });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await result).toBe('stale');
});

test('only the traced deadline codes leave an archive outcome unknown', () => {
  // The shell unary lane gives up at 45s with `engine_unavailable` while the daemon keeps archiving.
  expect(archiveOutcomeUnknown({ code: 'engine_unavailable', message: 'x', retryable: true })).toBe(true);
  expect(archiveOutcomeUnknown({ code: 'host_unresponsive', message: 'x', retryable: true })).toBe(true);
  for (const code of ['internal', 'harness_request_failed', 'invalid_request']) {
    expect(archiveOutcomeUnknown({ code, message: 'x', retryable: true })).toBe(false);
  }
  expect(archiveOutcomeUnknown(new Error('boom'))).toBe(false);
});
