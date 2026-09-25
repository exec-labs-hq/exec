import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  DEFAULT_COMPUTER_TAB_TITLE,
  newComputerTab,
  openComputerTab,
} from '../computer-tabs.js';
import { serializeWorkspaceTabs } from '../serialization-v1.js';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';

test('opening a computer tab adds one active computer mirror tab', () => {
  const state = openComputerTab({ tabs: [], activeId: '' });

  assert.equal(state.tabs.length, 1);
  const tab = state.tabs[0]!;
  assert.equal(tab.kind, 'computer');
  assert.equal(state.activeId, tab.id);
  assert.equal(tab.title, DEFAULT_COMPUTER_TAB_TITLE);
});

test('a computer tab defaults to Computer Use title and tracks targetApp', () => {
  const tab = newComputerTab('Google Chrome');
  assert.equal(tab.title, 'Computer Use');
  assert.equal(tab.targetApp, 'Google Chrome');
});

test('a computer tab can adopt an agent identity', () => {
  const tab = newComputerTab('Calculator', undefined, 'Antigravity');
  assert.equal(tab.agentName, 'Antigravity');
});

test('a computer tab is never persisted across a restart', () => {
  const state = openComputerTab({ tabs: [], activeId: '' }, 'Google Chrome');

  const restored = deserializeWorkspaceTabs(serializeWorkspaceTabs(state));

  assert.ok(restored);
  assert.deepEqual(restored.tabs, []);
  assert.equal(restored.activeId, '');
});
