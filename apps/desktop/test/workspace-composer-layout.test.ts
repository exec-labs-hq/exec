import assert from 'node:assert/strict';
import test from 'node:test';

import {
  resolveWorkspaceComposerOwner,
  workspaceComposerDockInsets,
} from '../ui/features/conversations/composer/workspace/model/workspace-composer-layout.js';

type Tab = { id: string; kind: 'chat' | 'terminal' | 'edit' | 'markdown' };

const chat: Tab = { id: 'chat', kind: 'chat' };
const terminal: Tab = { id: 'terminal', kind: 'terminal' };
const document: Tab = { id: 'document', kind: 'edit' };

// A terminal is a surface a person types into directly. It never carries the
// prompt box, however it was started: a prompt aimed at a Terminal agent is
// composed somewhere else and delivered into the terminal.
test('a terminal can never own the workspace composer', () => {
  assert.equal(resolveWorkspaceComposerOwner([terminal], terminal, null), null);
  assert.equal(resolveWorkspaceComposerOwner([chat, terminal], terminal, null), chat);
  assert.equal(resolveWorkspaceComposerOwner([terminal, document], terminal, null), document);
});

test('an explicit visible document wins without creating a second composer', () => {
  assert.equal(resolveWorkspaceComposerOwner([chat, document], chat, document), document);
  assert.equal(resolveWorkspaceComposerOwner([chat], chat, document), chat);
});

test('two terminals have no composer owner', () => {
  const secondTerminal: Tab = { id: 'terminal-2', kind: 'terminal' };
  assert.equal(resolveWorkspaceComposerOwner([terminal, secondTerminal], terminal, null), null);
});

test('the composer dock occupies only its owning split pane', () => {
  assert.deepEqual(workspaceComposerDockInsets('chat', null, 0, null), { left: 0, right: 0 });
  assert.deepEqual(workspaceComposerDockInsets('chat', 'chat', 1000, 420), { left: 0, right: 580 });
  assert.deepEqual(workspaceComposerDockInsets('terminal', 'chat', 1000, 420), { left: 421, right: 0 });
  assert.equal(workspaceComposerDockInsets(null, 'chat', 1000, 420), null);
  assert.equal(workspaceComposerDockInsets('chat', 'chat', 0, null), null);
});
