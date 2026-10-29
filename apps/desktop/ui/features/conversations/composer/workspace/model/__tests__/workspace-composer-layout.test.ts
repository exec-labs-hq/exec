import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  resolveWorkspaceComposerOwner,
  workspaceComposerDockInsets,
} from '../workspace-composer-layout.js';

type Tab = { id: string; kind: 'chat' | 'terminal' | 'edit' | 'markdown' | 'browser' | 'computer' | 'output' | 'canvas' | 'artifact' };

const chat: Tab = { id: 'chat', kind: 'chat' };
const terminal: Tab = { id: 'terminal', kind: 'terminal' };
const document: Tab = { id: 'document', kind: 'edit' };
const browser: Tab = { id: 'browser', kind: 'browser' };
const computer: Tab = { id: 'computer', kind: 'computer' };
const artifact: Tab = { id: 'artifact', kind: 'artifact' };

// A terminal is a surface a person types into directly. It never carries the
// prompt box, however it was started: a prompt aimed at a Terminal agent is
// composed somewhere else and delivered into the terminal.
test('a terminal can never own the workspace composer', () => {
  assert.equal(resolveWorkspaceComposerOwner([terminal], terminal, null), null);
  assert.equal(resolveWorkspaceComposerOwner([chat, terminal], terminal, null), chat);
  assert.equal(resolveWorkspaceComposerOwner([terminal, document], terminal, null), document);
  assert.equal(resolveWorkspaceComposerOwner([terminal, artifact], terminal, null), null);
});

// A browser tab is an interactive browser viewport that never carries the prompt dock.
test('a browser tab can never own the workspace composer', () => {
  assert.equal(resolveWorkspaceComposerOwner([browser], browser, null), null);
  assert.equal(resolveWorkspaceComposerOwner([chat, browser], browser, null), chat);
  assert.equal(resolveWorkspaceComposerOwner([browser, chat], browser, null), chat);
  assert.equal(resolveWorkspaceComposerOwner([terminal, browser], terminal, null), null);
  assert.equal(resolveWorkspaceComposerOwner([browser, computer], browser, null), null);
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

const canvas: Tab = { id: 'canvas', kind: 'canvas' };
test('a delegated chat without a conversation cannot own a composer or start a new agent', () => {
  const pending = { id: 'pending', kind: 'chat', sessionId: null, delegation: { workerId: 'worker-1' } };
  assert.equal(resolveWorkspaceComposerOwner([pending], pending, null), null);
  assert.equal(resolveWorkspaceComposerOwner([pending, chat], pending, null), chat);
});

test('another visible eligible tab owns the dock before a focused or preferred canvas', () => {
  assert.equal(resolveWorkspaceComposerOwner([chat, canvas], canvas, canvas), chat);
  assert.equal(resolveWorkspaceComposerOwner([canvas, document], canvas, null), document);
  assert.equal(resolveWorkspaceComposerOwner([terminal, canvas], terminal, null), canvas);
  assert.equal(resolveWorkspaceComposerOwner([canvas], canvas, null), canvas);
});
