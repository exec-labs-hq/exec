import { describe, expect, it } from 'vitest';

import { deserializeWorkspaceTabs } from '../../../../entities/workspace-tab/model/deserialization-v1.js';
import { serializeWorkspaceTabs } from '../../../../entities/workspace-tab/model/serialization-v1.js';
import type { ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { WorkerView } from '../../model/contracts.js';
import { bindWorkerChatTab, openWorkerChatTab } from '../workerChatTab.js';

const worker: WorkerView = {
  id: 'a', parentWorkerId: 'root', role: 'worker', headline: null, roleId: 'reviewer', roleName: 'Reviewer',
  planner: false, title: 'Review navigation', mutationCapability: 'read_only', liveness: 'failed', generation: 1,
  interfaceMode: 'managed', harnessId: 'codex', modelId: null, conversationId: null, lastActivity: null,
  latestReport: 'Agent did not start.', lastEventAtMs: 0, startedAtMs: null, endedAtMs: 0, mayHaveMutated: false,
  failureCode: 'unsupported_capability', holdsWriteLease: false,
};
const binding = { id: 'conv-a', threadId: 'thread-1', harnessId: 'codex', selectedModelId: null };
const pending: ChatWorkspaceTab = {
  id: 'worker-tab-a', kind: 'chat', title: worker.title, sessionId: null, threadId: 'thread-1',
  harnessId: 'codex', selectedModelId: null, delegation: { workerId: 'a', roleName: 'Reviewer' },
  pinned: true, unpinnedIndex: 3, revealed: true,
};

describe('managed worker chat tabs', () => {
  it('keeps the placeholder identity and pin when a saved-chat click raced admission', () => {
    const duplicate: ChatWorkspaceTab = { ...pending, ...binding, id: binding.id, sessionId: binding.id, pinned: false };
    const state = bindWorkerChatTab({ tabs: [pending, duplicate], activeId: pending.id }, worker, binding);
    expect(state.tabs).toHaveLength(1);
    expect(state.activeId).toBe(pending.id);
    expect(state.tabs[0]).toMatchObject({ id: pending.id, sessionId: binding.id, pinned: true, unpinnedIndex: 3, revealed: true });
  });

  it('keeps a person-renamed conversation title across worker snapshots', () => {
    const chat = { ...pending, sessionId: binding.id, title: 'My navigation review' };
    const state = bindWorkerChatTab({ tabs: [chat], activeId: chat.id }, worker, binding);
    expect(state.tabs[0]?.title).toBe('My navigation review');
  });

  it('preserves a pinned managed failure and report across restart', () => {
    const opened = openWorkerChatTab({ tabs: [pending], activeId: pending.id }, worker, 'thread-1');
    const restored = deserializeWorkspaceTabs(serializeWorkspaceTabs(opened));
    expect(restored?.tabs[0]).toMatchObject({ kind: 'chat', sessionId: null, pinned: true,
      workerOutcome: { liveness: 'failed', failureCode: 'unsupported_capability', report: 'Agent did not start.' },
    });
  });
});
