import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  NEW_BROWSER_TAB_TITLE,
  agentBrowserTab,
  browserWebviewLabel,
  newBrowserTab,
  openBrowserTab,
  updateBrowserTabPage,
} from '../browser-tabs.js';
import { serializeWorkspaceTabs } from '../serialization-v1.js';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import type { WorkspaceTabsState } from '../state.js';

test('opening a browser tab adds one active browser tab on the start page', () => {
  const state = openBrowserTab({ tabs: [], activeId: '' });

  assert.equal(state.tabs.length, 1);
  const tab = state.tabs[0]!;
  assert.equal(tab.kind, 'browser');
  assert.equal(state.activeId, tab.id);
  assert.equal(tab.title, NEW_BROWSER_TAB_TITLE);
  assert.ok(tab.kind === 'browser');
  assert.equal(tab.url, '', 'no page is loaded until the person goes somewhere');
  assert.equal(tab.webviewLabel, browserWebviewLabel(tab.id));
});

test('each browser tab carries its own id and its own webview label', () => {
  let state: WorkspaceTabsState = { tabs: [], activeId: '' };
  state = openBrowserTab(state);
  state = openBrowserTab(state);

  const labels = state.tabs.map((tab) => (tab.kind === 'browser' ? tab.webviewLabel : ''));
  const ids = state.tabs.map((tab) => tab.id);
  assert.equal(new Set(ids).size, 2);
  assert.equal(new Set(labels).size, 2);
});

test('a webview label is safe for a native webview identifier', () => {
  const state = openBrowserTab({ tabs: [], activeId: '' });
  const tab = state.tabs[0]!;
  assert.ok(tab.kind === 'browser');
  // No colon or other characters a Tauri webview label rejects.
  assert.match(tab.webviewLabel, /^[a-zA-Z0-9_-]+$/);
});

test('a browser tab is never persisted across a restart', () => {
  const state = openBrowserTab({ tabs: [], activeId: '' });

  const restored = deserializeWorkspaceTabs(serializeWorkspaceTabs(state));

  assert.ok(restored);
  assert.deepEqual(restored.tabs, []);
  assert.equal(restored.activeId, '');
});

test('an agent tab binds to the page it opened, and a mismatched label is refused', () => {
  const tab = agentBrowserTab('browser:0f5a', 'browser-0f5a', 'https://example.com');

  assert.ok(tab);
  assert.equal(tab.id, 'browser:0f5a');
  assert.equal(tab.webviewLabel, 'browser-0f5a');
  assert.equal(tab.url, 'https://example.com');
  assert.equal(tab.agentOwned, true);
  assert.equal(agentBrowserTab('browser:0f5a', 'browser-other', 'https://example.com'), null);
  assert.equal(agentBrowserTab('chat:0f5a', 'chat-0f5a', 'https://example.com'), null);
});

test('an explicit address wins over the start page', () => {
  assert.equal(newBrowserTab('https://example.com').url, 'https://example.com');
});

test('a tab follows its page title and address, and an unchanged page keeps the same state', () => {
  const state = openBrowserTab({ tabs: [], activeId: '' });
  const id = state.activeId;

  const titled = updateBrowserTabPage(state, id, { url: 'https://www.youtube.com/', title: 'YouTube' });
  assert.deepEqual(
    titled.tabs.map((tab) => (tab.kind === 'browser' ? [tab.url, tab.title] : null)),
    [['https://www.youtube.com/', 'YouTube']],
  );
  assert.equal(updateBrowserTabPage(titled, id, { url: 'https://www.youtube.com/', title: 'YouTube' }), titled);

  // No title yet: the address labels the tab; no address yet: nothing changes.
  const untitled = updateBrowserTabPage(titled, id, { url: 'https://github.com/', title: ' ' });
  assert.equal(untitled.tabs[0]?.title, 'https://github.com/');
  assert.equal(updateBrowserTabPage(untitled, id, { url: '', title: 'x' }), untitled);
});
