import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  UNTITLED_CHAT_TITLE,
  chatTabTitle,
  createUntitledChat,
  nameChatFromFirstMessage,
  bindHarnessChat,
} from '../ui/entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTabsState } from '../ui/entities/workspace-tab/model/state.js';

const homeFlowsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleHomeFlows.ts', import.meta.url), 'utf8');
const composerRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleComposerRuntime.ts', import.meta.url), 'utf8');
const workspaceSubmitSource = readFileSync(
  new URL('../ui/features/conversations/workspace/useSubmitHarnessText.ts', import.meta.url),
  'utf8',
);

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

test('both send paths name the chat, and only after the send is accepted', () => {
  const submit = workspaceSubmitSource;
  const sendAt = submit.indexOf('await sendHarnessText(ready.binding.sessionId, text, pastedText, displayText');
  const nameAt = submit.indexOf('nameChatFromFirstMessage(current, ready.binding.sessionId, displayText)');
  assert.ok(sendAt >= 0 && nameAt > sendAt, 'a rejected send must not rename the tab');

  const freeFlow = homeFlowsSource.slice(homeFlowsSource.indexOf('const startFreeFlow'));
  assert.match(freeFlow, /nameChatFromFirstMessage\(current, ready\.binding\.sessionId, (?:outcome|displayOutcome)\)/);

  // The window title reads from the active tab, so naming the tab fixes both.
  assert.match(composerRuntimeSource, /const workspaceTitle = root\.taskRuntimeState\.activeTaskConversationId[\s\S]{0,120}workspace\.activeWorkspaceTab\?\.title/);
});
