import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  UNTITLED_CHAT_TITLE,
  chatTabTitle,
  createUntitledChat,
  nameChatFromFirstMessage,
  bindHarnessChat,
} from '../chat-tabs.js';
import type { WorkspaceTabsState } from '../state.js';

/** A thread workspace whose single chat is bound to one live session. */
function boundChat(sessionId: string): WorkspaceTabsState {
  const tab = createUntitledChat('thread_1');
  const tabs: WorkspaceTabsState = { tabs: [tab], activeId: tab.id };
  return bindHarnessChat(tabs, tabs.activeId, { id: sessionId, harnessId: 'pi', modelId: null });
}

test('a short question becomes the label verbatim', () => {
  assert.equal(chatTabTitle('Rename the package'), 'Rename the package');
});

test('a multi-line question collapses to one readable line', () => {
  assert.equal(chatTabTitle('  Rename\n\tthe   package  '), 'Rename the package');
});

test('a long question is truncated on a word boundary', () => {
  const title = chatTabTitle(
    'Can you please look at the package.json file and rename the name field from tune-rpa to auto-rpa',
  );
  assert.ok(title.length <= 49, `expected a truncated label, received ${title.length} chars`);
  assert.ok(title.endsWith('…'), 'a truncated label must show it was cut');
  assert.doesNotMatch(title, / …$/, 'no dangling space before the ellipsis');
  assert.ok(title.startsWith('Can you please look at the package.json'), title);
});

test('one unbroken token still truncates instead of collapsing to nothing', () => {
  const title = chatTabTitle('A'.repeat(200));
  assert.equal(title, `${'A'.repeat(48)}…`);
});

test('a question with no words leaves the placeholder in place', () => {
  assert.equal(UNTITLED_CHAT_TITLE, 'New chat');
  assert.equal(chatTabTitle('   \n\t '), UNTITLED_CHAT_TITLE);
  const state = boundChat('conv_1');
  assert.equal(nameChatFromFirstMessage(state, 'conv_1', '   ').tabs[0]?.title, UNTITLED_CHAT_TITLE);
});

test('the first question names the chat', () => {
  const named = nameChatFromFirstMessage(boundChat('conv_1'), 'conv_1', 'Rename the package');
  assert.equal(named.tabs[0]?.title, 'Rename the package');
});

test('pasted text attachments name the chat from the actual pasted content instead of Pasted text.txt', () => {
  const named = nameChatFromFirstMessage(
    boundChat('conv_1'),
    'conv_1',
    'Attached 1 file:\nPasted text.txt',
    [{ text: 'Audit the swarm worker session popover and replace role labels with truncated chat content' }],
  );
  assert.equal(
    named.tabs[0]?.title,
    'Audit the swarm worker session popover and…',
  );
  assert.equal(
    chatTabTitle('Attached 1 file:\nPasted text.txt\n\nFix the sidebar timestamp alignment'),
    'Fix the sidebar timestamp alignment',
  );
});

test('later questions never rename a chat the person already recognises', () => {
  const named = nameChatFromFirstMessage(boundChat('conv_1'), 'conv_1', 'Rename the package');
  const again = nameChatFromFirstMessage(named, 'conv_1', 'Now add a settings page');
  assert.equal(again.tabs[0]?.title, 'Rename the package');
  assert.equal(again, named, 'an unchanged state must be returned by reference');
});

test('a question only names the chat that sent it', () => {
  const state = boundChat('conv_1');
  const other = nameChatFromFirstMessage(state, 'conv_other', 'Rename the package');
  assert.equal(other, state);
  // An unbound draft chat has no session, so nothing can name it by accident.
  const draft = { tabs: [createUntitledChat('thread_1')], activeId: 'x' };
  assert.equal(nameChatFromFirstMessage(draft, 'conv_1', 'Rename the package'), draft);
});

test('a bound chat that names another agent or model is restored to its conversation', async () => {
  const { reconcileBoundChatTabs } = await import('../chat-tabs.js');
  const tabs = boundChat('conv_codex');
  const corrupted: WorkspaceTabsState = {
    ...tabs,
    tabs: tabs.tabs.map((tab) => ({ ...tab, harnessId: 'codex', selectedModelId: 'opencode/mimo-v2.6-flash-free' })),
  };
  const bindings = { conv_codex: { binding: { harnessId: 'codex', selectedModelId: 'gpt-6.1-sol' } } };

  const healed = reconcileBoundChatTabs(corrupted, bindings);

  assert.equal((healed.tabs[0] as { selectedModelId: string }).selectedModelId, 'gpt-6.1-sol');
  assert.equal(reconcileBoundChatTabs(healed, bindings), healed, 'nothing to fix returns the same state');
  assert.equal(reconcileBoundChatTabs(corrupted, {}), corrupted, 'an unknown conversation is left alone');
});
