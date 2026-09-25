import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  NEW_BROWSER_TAB_TITLE,
  NEW_BROWSER_TAB_URL,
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
  assert.equal(tab.url, NEW_BROWSER_TAB_URL);
  assert.equal(NEW_BROWSER_TAB_URL, 'https://www.google.com');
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

test('an MCP open request remains bound to the webview it asked the UI to create', () => {
  const tab = newBrowserTab('mcp-request-1');

  assert.equal(tab.mcpOpenRequestId, 'mcp-request-1');
  // An agent's tab stays blank until the agent navigates it.
  assert.equal(tab.url, '');
  assert.equal(tab.webviewLabel, browserWebviewLabel(tab.id));
});

test('an explicit address wins over the start page', () => {
  assert.equal(newBrowserTab(undefined, 'https://example.com').url, 'https://example.com');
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
