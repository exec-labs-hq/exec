import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archiveWorkspaceTabs } from '../archive-tabs.js';
import { serializeWorkspaceTabs } from '../serialization-v1.js';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import type { WorkspaceTabsState } from '../state.js';

test('archive keeps terminal identities and prevents saved tickets becoming new shells', () => {
  const state: WorkspaceTabsState = {
    activeId: 'fork',
    tabs: [
      {
        id: 'fork',
        kind: 'terminal',
        title: 'Codex',
        threadId: '42',
        slotId: 'fork-slot',
        cwd: '/repo',
        launch: {
          kind: 'agent-session',
          ticketId: 'process-local',
          agentName: 'Codex',
          icon: 'codex',
        },
      },
      {
        id: 'agent',
        kind: 'terminal',
        title: 'Antigravity',
        threadId: '42',
        slotId: 'agent-slot',
        cwd: '/repo',
        launch: {
          kind: 'agent',
          agentId: 'antigravity',
          agentName: 'Antigravity',
          icon: 'antigravity',
          prompt: 'First prompt',
        },
      },
      {
        id: 'shell',
        kind: 'terminal',
        title: 'Terminal',
        threadId: '42',
        slotId: 'shell-slot',
        cwd: '/repo',
        launch: { kind: 'shell' },
      },
      {
        id: 'chat',
        kind: 'chat',
        title: 'Managed chat',
        threadId: '42',
        sessionId: 'conversation-1',
        harnessId: 'codex',
        selectedModelId: 'model-1',
      },
    ],
  };
  const saved = archiveWorkspaceTabs(state);
  const restored = deserializeWorkspaceTabs(serializeWorkspaceTabs(saved))!;
  assert.equal(restored.activeId, 'fork');
  assert.equal(restored.tabs.length, 4);
  for (const id of ['fork', 'agent']) {
    const tab = restored.tabs.find((item) => item.id === id)!;
    assert.equal(tab.kind, 'terminal');
    if (tab.kind === 'terminal') {
      assert.equal(tab.pausedByArchive, true);
      assert.equal(tab.launch.kind, id === 'fork' ? 'agent-session' : 'agent');
      assert.equal(tab.title, id === 'fork' ? 'Codex' : 'Antigravity');
    }
  }
  const shell = restored.tabs.find((item) => item.id === 'shell')!;
  assert.equal(shell.kind === 'terminal' && shell.pausedByArchive, undefined);
  const chat = restored.tabs.find((item) => item.id === 'chat')!;
  assert.equal(chat.kind, 'chat');
  if (chat.kind === 'chat') {
    assert.equal(chat.sessionId, 'conversation-1');
    assert.equal(chat.threadId, '42');
    assert.equal(chat.harnessId, 'codex');
    assert.equal(chat.selectedModelId, 'model-1');
  }
  const original = state.tabs[0]!;
  assert.equal(original.kind === 'terminal' && original.pausedByArchive, undefined);
});
