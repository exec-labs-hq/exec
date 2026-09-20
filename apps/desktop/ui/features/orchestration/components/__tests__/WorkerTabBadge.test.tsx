import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { RunView, WorkerLiveness, WorkerView } from '../../model/contracts.js';
import { OrchestrationContextForTests } from '../../runtime/useOrchestration.js';
import { WorkerTabBadge } from '../WorkerTabBadge.js';

function worker(id: string, liveness: WorkerLiveness): WorkerView {
  return {
    id,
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
          agentsByThread: new Map(),
          nowMs: 0,
          refresh: async () => {},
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
    const html = render([worker('w1', 'working'), worker('w2', 'ready')], 'parent-1');

    expect(html).toContain('aria-label="2 workers, 1 working. Show workers"');
  });

  it('says a single worker in the singular', () => {
    const html = render([worker('w1', 'ready')], 'parent-1');

    expect(html).toContain('aria-label="1 worker. Show workers"');
  });
});
