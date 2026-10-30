import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { RunView, WorkerLiveness, WorkerView } from '../../model/contracts.js';
import { OrchestrationContextForTests } from '../../runtime/useOrchestration.js';
import { WorkerTabBadge } from '../WorkerTabBadge.js';

type DurableWorker = WorkerView & {
  parentWorkerId: string | null;
  role: 'orchestrator' | 'worker';
  headline: string | null;
};

function worker(
  id: string,
  liveness: WorkerLiveness,
  parentWorkerId: string | null = 'root',
  role: DurableWorker['role'] = 'worker',
): DurableWorker {
  return {
    id,
    parentWorkerId,
    role,
    headline: null,
    roleId: 'builtin_investigator',
    roleName: 'Investigator',
    planner: false,
    title: 'repo-purpose',
    mutationCapability: 'read_only',
    liveness,
    generation: 1,
    interfaceMode: 'managed',
    harnessId: 'codex',
    modelId: null,
    conversationId: `conversation-${id}`,
    lastActivity: null,
    latestReport: null,
    lastEventAtMs: 0,
    startedAtMs: 0,
    endedAtMs: null,
    mayHaveMutated: false,
    failureCode: null,
    holdsWriteLease: false,
  };
}

function render(workers: WorkerView[], conversationId: string | null): string {
  const run: RunView = {
    runId: 'run-1',
    threadId: 'thread-1',
    parentConversationId: 'parent-1',
    parentTitle: 'Parent',
    createdAtMs: 0,
    planDecision: null,
    workers,
  };
  return renderToStaticMarkup(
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
      createElement(WorkerTabBadge, { conversationId, onOpenWorker: () => {} }),
    ),
  );
}

describe('WorkerTabBadge', () => {
  it('draws nothing on a chat that has delegated nothing', () => {
    expect(render([], 'parent-1')).toBe('');
  });

  it('draws nothing on a chat that is not a parent', () => {
    expect(render([worker('w1', 'working')], 'someone-else')).toBe('');
  });

  it('counts the workers behind the parent tab', () => {
    const html = render([
      worker('root', 'ready', null, 'orchestrator'),
      worker('w1', 'working'),
      worker('w2', 'ready'),
    ], 'parent-1');

    expect(html).toContain('aria-label="2 direct areas, 1 working. Show workers"');
  });

  it('says a single worker in the singular', () => {
    const html = render([worker('root', 'ready', null, 'orchestrator'), worker('w1', 'ready')], 'parent-1');

    expect(html).toContain('aria-label="1 direct area. Show workers"');
  });

  it('does not count a grandchild in its direct-child badge', () => {
    const html = render([
      worker('root', 'ready', null, 'orchestrator'),
      worker('sub', 'working', 'root', 'orchestrator'),
      worker('leaf', 'working', 'sub'),
    ], 'parent-1');

    expect(html).toContain('aria-label="1 direct area, 1 working. Show workers"');
    expect(html).not.toContain('2 direct areas');
  });

  it('shows a sub-orchestrator only its own direct child', () => {
    const html = render([
      worker('root', 'ready', null, 'orchestrator'),
      worker('sub', 'working', 'root', 'orchestrator'),
      worker('leaf', 'working', 'sub'),
    ], 'conversation-sub');

    expect(html).toContain('aria-label="1 direct area, 1 working. Show workers"');
    expect(html).toContain('>1</span>');
  });

  it('renders at workspace level with plus-button styling when explicit run is provided', () => {
    const run: RunView = {
      runId: 'run-1',
      threadId: 'thread-1',
      parentConversationId: 'parent-1',
      parentTitle: 'Parent',
      createdAtMs: 0,
      planDecision: null,
      workers: [
        worker('root', 'ready', null, 'orchestrator'),
        worker('w1', 'working'),
      ],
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
        createElement(WorkerTabBadge, { run, onOpenWorker: () => {} }),
      ),
    );

    expect(html).toContain('h-6 w-6');
    expect(html).toContain('text-muted-foreground interactive-surface');
    expect(html).toContain('aria-label="1 direct area, 1 working. Show workers"');
  });
});
