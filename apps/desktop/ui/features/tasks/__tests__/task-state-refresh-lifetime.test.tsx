import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useTaskState } from '../hooks/useTaskState.js';
import { deferred } from './personal-session-fixture.js';

const load = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/harness/tasks.js', () => ({ loadTasks: load }));
vi.mock('../../../platform/tauri/projects/archive-events.js', () => ({ onArchiveRestored: () => () => undefined }));

test.each(['success', 'error'])('refresh %s cannot install list or error outside its captured lifetime', async outcome => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.createElement('div'));
  let state!: ReturnType<typeof useTaskState>;
  function Probe() { state = useTaskState(); return null; }
  const original = { tasks: [], nextCursor: null };
  const first = { ...original, tasks: [{ conversationId: 'owned' }] };
  load.mockReset().mockResolvedValue(first);
  try {
    await act(async () => root.render(<Probe />));
    expect(state.taskState.tasks).toEqual(first.tasks);
    const waiting = deferred<typeof first>();
    load.mockReturnValueOnce(waiting.promise);
    let current = true;
    const refresh = state.refreshTasks(() => current);
    current = false;
    if (outcome === 'success') waiting.resolve({ ...original });
    else waiting.reject(new Error('Stale list load failed'));
    await act(async () => { await refresh; });
    expect(state.taskState.tasks).toEqual(first.tasks);
    expect(state.taskWorkspaceError).toBeNull();
  } finally { await act(async () => root.unmount()); }
});
