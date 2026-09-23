import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TerminalWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { RunView, WorkerView } from '../../model/contracts.js';
import { OrchestrationContextForTests } from '../../runtime/useOrchestration.js';
import { OrchestrationContextBarHost } from '../OrchestrationContextBarHost.js';

function makeWorker(id: string, liveness: WorkerView['liveness'], parentWorkerId: string | null = null, role: WorkerView['role'] = 'worker'): WorkerView {
  return {
    id,
    title: `Worker ${id}`,
    headline: `Objective for ${id}`,
    role,
    parentWorkerId,
    roleId: `role-${id}`,
    roleName: `Role ${id}`,
    planner: false,
    mutationCapability: 'read_only',
    generation: 1,
    interfaceMode: 'terminal',
    harnessId: 'exec',
    modelId: 'gpt-4o',
    conversationId: null,
    terminalSlotId: null,
    execTaskId: null,
    task: null,
    lastActivity: null,
    latestReport: null,
    lastEventAtMs: 0,
    startedAtMs: 0,
    endedAtMs: null,
    mayHaveMutated: false,
    failureCode: null,
    holdsWriteLease: false,
    liveness,
  };
}

describe('OrchestrationContextBarHost', () => {
  const root = makeWorker('root', 'ready', null, 'orchestrator');
  const leaf = makeWorker('leaf-1', 'working', 'root', 'worker');

  const run: RunView = {
    runId: 'run-1',
    threadId: 'thread-1',
    parentConversationId: 'parent-chat',
    parentTitle: 'Root Orchestrator',
    createdAtMs: 0,
    planDecision: null,
    workers: [root, leaf],
  };

  it('renders leaf worker context bar with open parent and dismiss button on terminal worker tabs', () => {
    const terminalTab: TerminalWorkspaceTab = {
      id: 'worker-tab-leaf-1',
      title: 'Worker leaf-1',
      kind: 'terminal',
      slotId: 'slot-leaf-1',
      threadId: 'thread-1',
      cwd: '/workspace',
      delegation: { workerId: 'leaf-1', roleName: 'Worker' },
      launch: { kind: 'worker', workerId: 'leaf-1', roleId: 'role-leaf-1', roleName: 'Worker', ptyId: null },
    };

    const html = renderToStaticMarkup(
      createElement(
        OrchestrationContextForTests.Provider,
        {
          value: {
            runsByThread: new Map([[run.threadId, run]]),
            agentsByThread: new Map(),
            nowMs: 0,
            refresh: async () => {},
            dismissContextBar: () => {},
            isContextBarDismissed: () => false,
          },
        },
        createElement(OrchestrationContextBarHost, {
          activeTab: terminalTab,
          activeConversationId: null,
          onOpenConversation: () => {},
          onOpenWorker: () => {},
        }),
      ),
    );

    expect(html).toContain('Objective for leaf-1');
    expect(html).not.toContain('Working');
    expect(html).toContain('Open parent Worker root');
    expect(html).toContain('Dismiss');
  });

  it('renders orchestrator context bar with dismiss button on orchestrator tabs', () => {
    const html = renderToStaticMarkup(
      createElement(
        OrchestrationContextForTests.Provider,
        {
          value: {
            runsByThread: new Map([[run.threadId, run]]),
            agentsByThread: new Map(),
            nowMs: 0,
            refresh: async () => {},
            dismissContextBar: () => {},
            isContextBarDismissed: () => false,
          },
        },
        createElement(OrchestrationContextBarHost, {
          activeTab: null,
          activeConversationId: 'parent-chat',
          onOpenConversation: () => {},
          onOpenWorker: () => {},
        }),
      ),
    );

    expect(html).toContain('Objective for root');
    expect(html).not.toContain('1 Delegated');
    expect(html).toContain('Dismiss');
  });

  it('respects context bar dismissal', () => {
    const html = renderToStaticMarkup(
      createElement(
        OrchestrationContextForTests.Provider,
        {
          value: {
            runsByThread: new Map([[run.threadId, run]]),
            agentsByThread: new Map(),
            nowMs: 0,
            refresh: async () => {},
            dismissContextBar: () => {},
            isContextBarDismissed: (key) => key === 'run-1',
          },
        },
        createElement(OrchestrationContextBarHost, {
          activeTab: null,
          activeConversationId: 'parent-chat',
          onOpenConversation: () => {},
          onOpenWorker: () => {},
        }),
      ),
    );

    expect(html).toBe('');
  });
});
