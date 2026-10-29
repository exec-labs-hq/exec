import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { RunView, WorkerView } from '../../model/contracts.js';
import { OrchestrationContextForTests, type OrchestrationContextValue } from '../../runtime/useOrchestration.js';
import { ManagedWorkerState } from '../ManagedWorkerState.js';

const tab: ChatWorkspaceTab = {
  id: 'worker-tab-a', kind: 'chat', title: 'Review navigation', threadId: 'thread-1', sessionId: null,
  harnessId: 'codex', selectedModelId: null, delegation: { workerId: 'a', roleName: 'Reviewer' },
  workerOutcome: { liveness: 'failed', failureCode: 'unsupported_capability', report: 'Earlier report' },
};
const worker: WorkerView = {
  id: 'a', parentWorkerId: 'root', role: 'worker', headline: null, roleId: 'reviewer', roleName: 'Reviewer',
  planner: false, title: 'Review navigation', mutationCapability: 'read_only', liveness: 'working', generation: 2,
  interfaceMode: 'managed', harnessId: 'codex', modelId: null, conversationId: null, lastActivity: null,
  latestReport: null, lastEventAtMs: 0, startedAtMs: null, endedAtMs: null, mayHaveMutated: false,
  failureCode: null, holdsWriteLease: false,
};
const run: RunView = {
  runId: 'run-1', threadId: 'thread-1', parentConversationId: 'parent-chat', parentTitle: 'Parent',
  createdAtMs: 0, planDecision: null,
  workers: [{ ...worker, id: 'root', parentWorkerId: null, role: 'orchestrator' }, worker],
};
const context: OrchestrationContextValue = {
  runs: [run], runsByThread: new Map([['thread-1', run]]), nowMs: 0, refresh: async () => {},
  dismissContextBar: () => {}, isContextBarDismissed: () => false, agentsPanelThreadId: null,
  requestAgentsPanel: () => {}, clearAgentsPanelRequest: () => {},
};

describe('ManagedWorkerState', () => {
  it('shows the last known task outcome while the run snapshot is unavailable', () => {
    const html = renderToStaticMarkup(<ManagedWorkerState tab={tab} />);
    expect(html).toContain('This agent couldn&#x27;t start');
    expect(html).toContain('Earlier report');
    expect(html).not.toContain('unsupported_capability');
  });

  it('uses authoritative cleared failure and report fields instead of stale tab data', () => {
    const html = renderToStaticMarkup(<OrchestrationContextForTests value={context}><ManagedWorkerState tab={tab} /></OrchestrationContextForTests>);
    expect(html).toContain('Preparing this conversation');
    expect(html).not.toContain('Earlier report');
    expect(html).not.toContain('Failed');
  });

  it('opens the direct parent chat and closes only the current view', async () => {
    const onOpenConversation = vi.fn();
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => root.render(<OrchestrationContextForTests value={context}><ManagedWorkerState tab={tab} onOpenConversation={onOpenConversation} onClose={onClose} /></OrchestrationContextForTests>));
    const buttons = Array.from(host.querySelectorAll('button'));
    await act(async () => buttons.find((button) => button.textContent === 'Back to parent chat')!.click());
    expect(onOpenConversation).toHaveBeenCalledWith('parent-chat');
    await act(async () => buttons.find((button) => button.textContent === 'Close tab')!.click());
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
    host.remove();
  });
});
