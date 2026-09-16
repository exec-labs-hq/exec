import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { LoopRun } from '../../model/contracts.js';
import { useLoopActions, type LoopActions } from '../useLoopActions.js';

const mocks = vi.hoisted(() => ({ loopRunLocation: vi.fn() }));

vi.mock('../../api.js', () => ({ loopRunLocation: mocks.loopRunLocation }));

const run: LoopRun = {
  id: 'run_1', loopId: 'loop_1', projectId: 'project_1', triggerKind: 'schedule', status: 'ready',
  scheduledForMs: null, version: 1, definitionVersion: 1, name: 'Dependency drift', maxRunSeconds: 60,
  deadlineAtMs: null, startedAtMs: null, terminalAtMs: null, reasonCode: null, createdAtMs: 1, updatedAtMs: 1,
};

let host: HTMLDivElement;
let root: Root;
let actions: LoopActions;
let refresh = vi.fn<() => Promise<void>>();
let onOpenThread = vi.fn<(threadId: string) => void>();

function Probe(): null {
  actions = useLoopActions({ refresh, onOpenThread });
  return null;
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  refresh = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  onOpenThread = vi.fn<(threadId: string) => void>();
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function mount(): Promise<void> {
  await act(async () => root.render(<Probe />));
}

test('successful work refreshes, notices, and clears busy state', async () => {
  await mount();
  await act(async () => actions!.run(async () => undefined, 'Loop updated'));

  expect(refresh).toHaveBeenCalledOnce();
  expect(actions!.notice).toBe('Loop updated');
  expect(actions!.busy).toBe(false);
  expect(actions!.error).toBeNull();
});

test('failed work keeps the fallback error and resets busy without refreshing', async () => {
  await mount();
  await act(async () => actions!.run(async () => Promise.reject({}), 'Loop updated'));

  expect(refresh).not.toHaveBeenCalled();
  expect(actions!.error).toBe('That could not be completed. Try again.');
  expect(actions!.busy).toBe(false);
});

test('a Run opens its local workspace or keeps the exact unavailable explanation', async () => {
  await mount();
  mocks.loopRunLocation.mockResolvedValueOnce({ threadId: 'thread_1', reportAvailable: true });
  await act(async () => actions!.openRun(run));
  expect(onOpenThread).toHaveBeenCalledWith('thread_1');

  mocks.loopRunLocation.mockResolvedValueOnce({ threadId: null, reportAvailable: true });
  await act(async () => actions!.openRun(run));
  expect(actions!.error).toBe('This Run has no workspace on this computer yet. Its report is still available.');
  await act(async () => actions!.dismiss());
  expect(actions!.error).toBeNull();
});
