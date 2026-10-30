import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';

import type { RunView, WorkerLiveness, WorkerView } from '../../model/contracts.js';
import { orchestrationTreeContext } from '../../model/tree.js';
import { OrchestrationContextBar } from '../OrchestrationContextBar.js';

const PASTED = 'Attached 1 file:\nPasted text.txt:\nRefactor the session list layout';

function worker(id: string, parent: string | null, liveness: WorkerLiveness, title = id): WorkerView {
  return {
    id, parentWorkerId: parent, role: parent ? 'worker' : 'orchestrator', headline: null,
    roleId: id, roleName: id, planner: false, title, mutationCapability: 'read_only', liveness,
    generation: 1, interfaceMode: 'managed', harnessId: 'codex', modelId: null,
    conversationId: `${id}-conversation`, lastActivity: null, latestReport: null, lastEventAtMs: 0,
    startedAtMs: 0, endedAtMs: null, mayHaveMutated: false, failureCode: null, holdsWriteLease: false,
  };
}

const run = (rootTitle: string): RunView => ({
  runId: 'run-1', threadId: 'thread-1', parentConversationId: 'root-conversation', parentTitle: 'Chat',
  createdAtMs: 0, planDecision: null,
  workers: [
    worker('root', null, 'working', rootTitle),
    worker('scout', 'root', 'ready', 'Research the landscape'),
    worker('builder', 'root', 'needs_parent', 'Build the artifact'),
  ],
});

async function strip(target: string, rootTitle = 'Chat'): Promise<HTMLElement> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const context = orchestrationTreeContext(run(rootTitle), target);
  if (!context) throw new Error('Expected a tree context');
  await act(async () => createRoot(host).render(createElement(OrchestrationContextBar, {
    context, onView: () => {}, onOpenParent: () => {}, onDismiss: () => {},
  })));
  return host;
}

describe('OrchestrationContextBar layout', () => {
  it.each([['the lead', 'root-conversation'], ['a worker', 'scout-conversation']])(
    'puts the trigger directly against the close button for %s',
    async (_name, target) => {
      const host = await strip(target);
      const close = host.querySelector('[aria-label="Dismiss context"]')!;
      const trigger = host.querySelector('button[aria-haspopup="dialog"]')!;
      expect(close.previousElementSibling).toBe(trigger);
      expect(trigger.querySelector('[role="img"]')).not.toBeNull();
      host.remove();
    },
  );

  it('names every strip after its own tab on the left', async () => {
    const lead = await strip('root-conversation', 'Research RL environments');
    expect(lead.querySelector('span[title]')?.textContent).toBe('Research RL environments');
    const leaf = await strip('scout-conversation');
    expect(leaf.querySelector('span[title]')?.textContent).toBe('Research the landscape');
  });

  it('names a chat that started from pasted text after what was pasted', async () => {
    const lead = await strip('root-conversation', PASTED);
    expect(lead.querySelector('span[title]')?.textContent).toBe('Refactor the session list layout');
    const leaf = await strip('scout-conversation', PASTED);
    expect(leaf.querySelector('[aria-label^="Open parent"]')?.getAttribute('aria-label'))
      .toBe('Open parent Refactor the session list layout');
  });

  it('shows a worker state as a word, not an unlabelled glyph', async () => {
    const leaf = await strip('builder-conversation');
    expect(leaf.querySelector('button[aria-haspopup="dialog"] [role="img"]')?.textContent).toBe('Needs you');
  });
});
