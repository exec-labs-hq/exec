import { expect, test, vi } from 'vitest';
import { delegatedWorkerOpener } from '../delegatedWorkerOpener.js';
import type { WorkerView } from '../../../../../features/orchestration/public.js';
import { emptyWorkspaceTabs } from '../../../../../entities/workspace-tab/model/state.js';

test('an external root cannot open a fake chat or terminal', () => {
  const setWorkspaceTabs = vi.fn();
  const setWorkspaceSplit = vi.fn();
  const openSavedConversation = vi.fn();
  const root: WorkerView = {
    id: 'external-root', role: 'orchestrator', parentWorkerId: null, roleId: 'root', roleName: 'External',
    title: 'Cursor project', headline: null, planner: false, interfaceMode: 'external', harnessId: null,
    modelId: null, mutationCapability: 'read_only', liveness: 'working', generation: 1, conversationId: null,
    lastActivity: null, latestReport: null, lastEventAtMs: 0, startedAtMs: 0, endedAtMs: null,
    mayHaveMutated: false, failureCode: null, holdsWriteLease: false,
  };
  delegatedWorkerOpener({ activeThreadId: 'checkout', openSavedConversation, setWorkspaceTabs,
    workspaceTabsRef: { current: emptyWorkspaceTabs() }, setWorkspaceSplit })(root);
  expect(setWorkspaceTabs).not.toHaveBeenCalled();
  expect(setWorkspaceSplit).not.toHaveBeenCalled();
  expect(openSavedConversation).not.toHaveBeenCalled();
});
