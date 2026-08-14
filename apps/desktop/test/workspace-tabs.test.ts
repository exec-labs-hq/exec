import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addHarnessDraftChat,
  chatTabDismissal,
  initialThreadWorkspaceTabs,
  openStoredChatTab,
} from '../ui/console/workspace-tabs.js';

test('worktree restoration focuses its durable conversation even when another chat is open', () => {
  let state = initialThreadWorkspaceTabs('thread-1');
  state = openStoredChatTab(state, {
    id: 'codex-older',
    threadId: 'thread-1',
    title: 'Codex chat',
    harnessId: 'codex',
    selectedModelId: 'gpt-5.6-codex',
  });

  state = openStoredChatTab(state, {
    id: 'pi-last-active',
    threadId: 'thread-1',
    title: 'Pi chat',
    harnessId: 'pi',
    selectedModelId: 'pi-default',
  });

  assert.equal(state.activeId, 'pi-last-active');
});

test('loading historical chats without activation cannot override the durable restore pointer', () => {
  let state = initialThreadWorkspaceTabs('thread-1');
  for (const id of ['newest', 'middle', 'oldest']) {
    state = openStoredChatTab(state, {
      id,
      threadId: 'thread-1',
      title: id,
      harnessId: 'codex',
      selectedModelId: null,
    }, { activate: false });
  }
  state = openStoredChatTab(state, {
    id: 'middle',
    threadId: 'thread-1',
    title: 'middle',
    harnessId: 'codex',
    selectedModelId: null,
  });

  assert.equal(state.activeId, 'middle');
});

test('native-session recovery starts a clean chat with the selected harness and model', () => {
  const state = addHarnessDraftChat(initialThreadWorkspaceTabs('thread-1'), {
    threadId: 'thread-1',
    harnessId: 'codex',
    selectedModelId: 'gpt-5.6-codex',
  });
  const active = state.tabs.find((tab) => tab.id === state.activeId);

  assert.ok(active && active.kind === 'chat');
  assert.equal(active.sessionId, null);
  assert.equal(active.harnessId, 'codex');
  assert.equal(active.selectedModelId, 'gpt-5.6-codex');
});

test('dismissing a chat tab detaches the view without closing its durable conversation', () => {
  let state = initialThreadWorkspaceTabs('thread-1');
  state = openStoredChatTab(state, {
    id: 'conversation-1',
    threadId: 'thread-1',
    title: 'Codex chat',
    harnessId: 'codex',
    selectedModelId: null,
  });
  const tab = state.tabs.find((candidate) => candidate.id === 'conversation-1');
  assert.ok(tab?.kind === 'chat');

  assert.deepEqual(chatTabDismissal(tab), {
    detachView: true,
    unbindVoice: true,
    closeHarnessSession: false,
    requiresWorkingConfirmation: false,
  });
});
