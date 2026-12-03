import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { VoiceHistoryEntry, VoiceHistoryPageResult } from '../../../platform/tauri/voice-history.js';
import { boundHistorySearch, filtersToQuery, groupVoiceHistory, INITIAL_HISTORY_FILTERS } from '../model/voice-history.js';
import { useVoiceHistory } from '../runtime/useVoiceHistory.js';

const native = vi.hoisted(() => ({ list: vi.fn(), on: vi.fn(), unsubscribe: vi.fn() }));
vi.mock('../../../platform/tauri/voice-history.js', () => ({ listVoiceHistory: native.list }));
vi.mock('../../../platform/tauri/events.js', () => ({ on: native.on }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let view: ReturnType<typeof useVoiceHistory>;
let changed: () => void;
let requests: Array<(page: VoiceHistoryPageResult) => void>;

function TestView({ filters = INITIAL_HISTORY_FILTERS }: { filters?: typeof INITIAL_HISTORY_FILTERS }): null {
  view = useVoiceHistory('account', filters);
  return null;
}

const entry = (id: string, createdAt = 100): VoiceHistoryEntry =>
  ({ id, text: id, kind: 'dictation', appName: 'Exec', createdAt });
const result = (entries: VoiceHistoryEntry[], nextCursor: VoiceHistoryPageResult['nextCursor'] = null): VoiceHistoryPageResult =>
  ({ entries, nextCursor, apps: ['Exec'], enabled: true });

function respond(index: number, page: VoiceHistoryPageResult): void {
  const resolve = requests[index];
  if (!resolve) throw new Error(`No pending history request at index ${index}`);
  resolve(page);
}

beforeEach(() => {
  root = createRoot(document.createElement('div'));
  requests = [];
  native.list.mockReset().mockImplementation(() => new Promise((resolve) => requests.push(resolve)));
  native.on.mockReset().mockImplementation(async (_event: string, handler: () => void) => {
    changed = handler;
    return native.unsubscribe;
  });
  native.unsubscribe.mockReset();
  vi.useFakeTimers();
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

test('discards out-of-order search results and resets a paginated cursor when filters change', async () => {
  await act(async () => root.render(<TestView />));
  expect(view.loading).toBe(true);
  await act(async () => respond(0, result([entry('newest')], { createdAt: 100, id: 'newest' })));
  await act(async () => view.goOlder?.());
  expect(native.list).toHaveBeenLastCalledWith('account', { cursor: { createdAt: 100, id: 'newest' } });
  expect(view.goNewer).toBeDefined();
  expect(view.page?.entries).toEqual([entry('newest')]);
  expect(view.loading).toBe(false);
  expect(view.updating).toBe(true);

  await act(async () => root.render(<TestView filters={{ ...INITIAL_HISTORY_FILTERS, search: 'matching' }} />));
  expect(native.list).toHaveBeenLastCalledWith('account', { search: 'matching' });
  expect(view.goNewer).toBeUndefined();
  expect(view.page?.entries).toEqual([entry('newest')]);
  expect(view.updating).toBe(true);
  await act(async () => respond(2, result([entry('matching')])));
  await act(async () => respond(1, result([entry('old result')])));
  expect(view.page?.entries.map(({ id }) => id)).toEqual(['matching']);
  expect(view.updating).toBe(false);
});

test('coalesces changes and fences stale snapshots when deleting a transcript', async () => {
  await act(async () => root.render(<TestView />));
  await act(async () => respond(0, result([entry('removed')])));
  await act(async () => {
    changed();
    changed();
    await vi.advanceTimersByTimeAsync(120);
  });
  expect(native.list).toHaveBeenCalledTimes(2);

  await act(async () => {
    view.removeFromPage('removed');
    respond(1, result([entry('removed')]));
  });
  expect(view.page?.entries).toEqual([]);
  await act(async () => respond(2, result([entry('arrived')])));
  expect(view.page?.entries.map(({ id }) => id)).toEqual(['arrived']);
});

test('keeps the current account catalog when an older page omits apps and still updates its enabled state', async () => {
  await act(async () => root.render(<TestView />));
  await act(async () => respond(0, { ...result([entry('newest')], { createdAt: 100, id: 'newest' }), apps: ['Exec', 'Notes'] }));
  await act(async () => view.goOlder?.());
  await act(async () => respond(1, { ...result([entry('older')]), apps: null, enabled: false }));
  expect(view.apps).toEqual(['Exec', 'Notes']);
  expect(view.enabled).toBe(false);
});

test('builds local calendar filters and groups adjacent days with Unicode-safe search bounds', () => {
  const now = new Date(2026, 2, 9, 14, 30);
  const yesterday = new Date(2026, 2, 8, 23, 59);
  expect(filtersToQuery({ search: '  अभिवादन ', kind: 'voice', date: 'week', appName: 'Exec' }, now)).toEqual({
    search: 'अभिवादन', kind: 'voice', since: new Date(2026, 2, 3).getTime(), appName: 'Exec',
  });
  expect(groupVoiceHistory([entry('today', +now), entry('yesterday', +yesterday)], now).map(({ label }) => label)).toEqual(['Today', 'Yesterday']);
  expect(boundHistorySearch(`${'😀'.repeat(256)}z`)).toBe('😀'.repeat(256));
});
