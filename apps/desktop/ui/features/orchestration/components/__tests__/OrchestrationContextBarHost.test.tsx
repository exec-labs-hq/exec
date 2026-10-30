import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { TerminalWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { RunView, WorkerView } from '../../model/contracts.js';
import { OrchestrationContextForTests } from '../../runtime/useOrchestration.js';
import { runBarDismissKey } from '../../model/run-selection.js';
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
            nowMs: 0,
            refresh: async () => {},
            dismissContextBar: () => {},
            isContextBarDismissed: () => false,
            agentsPanelThreadId: null,
            requestAgentsPanel: () => undefined,
            clearAgentsPanelRequest: () => undefined,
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
    expect(html).toContain('role="img" aria-label="Working"');
    expect(html).toContain('>Working<');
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
            nowMs: 0,
            refresh: async () => {},
            dismissContextBar: () => {},
            isContextBarDismissed: () => false,
            agentsPanelThreadId: null,
            requestAgentsPanel: () => undefined,
            clearAgentsPanelRequest: () => undefined,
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

    expect(html).toContain('1 agent');
    expect(html).toContain('1 working');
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
            nowMs: 0,
            refresh: async () => {},
            dismissContextBar: () => {},
            isContextBarDismissed: (key) => key === runBarDismissKey(run),
            agentsPanelThreadId: null,
            requestAgentsPanel: () => undefined,
            clearAgentsPanelRequest: () => undefined,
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
  const render = (
    runs: RunView[],
    props: { activeTab?: WorkspaceTab | null; activeConversationId: string | null },
    dismissed: (key: string) => boolean = () => false,
  ): string => renderToStaticMarkup(
    createElement(
      OrchestrationContextForTests.Provider,
      {
        value: {
          runs,
          runsByThread: new Map(runs.map((each) => [each.threadId, each])),
          nowMs: 0,
          refresh: async () => {},
          dismissContextBar: () => {},
          isContextBarDismissed: dismissed,
          agentsPanelThreadId: null,
          requestAgentsPanel: () => undefined,
          clearAgentsPanelRequest: () => undefined,
        },
      },
      createElement(OrchestrationContextBarHost, {
        activeTab: props.activeTab ?? null,
        activeConversationId: props.activeConversationId,
        onOpenConversation: () => {},
        onOpenWorker: () => {},
      }),
    ),
  );

  it("shows nothing for a chat that has started no orchestration, not another chat's older one in the same worktree", () => {
    const newChatTab = {
      id: 'a-new-chat', kind: 'chat', title: 'New chat', sessionId: 'a-new-chat',
      threadId: run.threadId, harnessId: 'pi', selectedModelId: null,
    } as WorkspaceTab;
    expect(render([run], { activeTab: newChatTab, activeConversationId: 'a-new-chat' })).toBe('');
  });

  it('shows the newest orchestration when two runs both name the chat or its agents', () => {
    const older: RunView = { ...run, runId: 'run-old', createdAtMs: 1, parentConversationId: 'old-chat' };
    const newer: RunView = {
      ...run, runId: 'run-new', createdAtMs: 2, parentConversationId: 'parent-chat',
      workers: [root, makeWorker('fresh', 'working', 'root', 'worker')],
    };
    expect(render([older, newer], { activeConversationId: 'parent-chat' })).toContain('1 agent');
  });

  it('brings a dismissed strip back when the run starts another agent', () => {
    const dismissedKey = runBarDismissKey(run);
    expect(render([run], { activeConversationId: 'parent-chat' }, (key) => key === dismissedKey)).toBe('');
    const grown: RunView = { ...run, workers: [...run.workers, makeWorker('leaf-2', 'working', 'root', 'worker')] };
    expect(render([grown], { activeConversationId: 'parent-chat' }, (key) => key === dismissedKey)).toContain('2 agents');
  });
});
