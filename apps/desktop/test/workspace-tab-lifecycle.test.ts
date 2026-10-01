import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const documentRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleDocumentRuntime.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/workspace/public.ts', import.meta.url), 'utf8');
const lifecycleSource = readFileSync(
  new URL('../ui/features/workspace/tabs/useWorkspaceTabLifecycle.ts', import.meta.url),
  'utf8',
);

test('Workspace tab lifecycle preserves close guards and durable chat rename rollback', () => {
  assert.match(documentRuntimeSource, /useWorkspaceTabLifecycle/);
  assert.match(documentRuntimeSource, /documentAgentTabId: documentRuntime\.documentAgent\.state\.run\?\.tabId \?\? null,/);
  assert.match(publicPortSource, /useWorkspaceTabLifecycle/);
  assert.match(lifecycleSource, /from '\.\.\/\.\.\/\.\.\/entities\/workspace-tab\/model\/state\.js';/);
  assert.match(lifecycleSource, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/harness\/conversations\.js';/);
  assert.doesNotMatch(lifecycleSource, /shared\/ipc/);
  assert.match(lifecycleSource, /if \(documentAgentTabId === id\) \{\s+stopDocumentAgent\(\);\s+return;/);
  assert.match(lifecycleSource, /dismissWorkspaceTabs\(\[id\]\)\.then\(\(dismissed\) => \{[\s\S]*?if \(dismissed\) \{/);
  assert.match(lifecycleSource, /if \(tab\?\.kind === 'goal' && workspaceTabsRef\.current\.activeId === id\) \{[\s\S]*?confirmLeave\(\)/);
  assert.match(lifecycleSource, /setWorkspaceTabs\(\(current\) => renameTab\(current, id, title\)\);/);
  assert.match(lifecycleSource, /if \(tab\.kind !== 'chat' \|\| !tab\.sessionId\) return;/);
  assert.match(lifecycleSource, /renameHarnessConversation\(tab\.sessionId, title\)[\s\S]*?invalidateConversationList/);
  assert.match(lifecycleSource, /currentTab\?\.title === title \? renameTab\(current, id, tab\.title\) : current/);
  assert.match(lifecycleSource, /The conversation title couldn't be saved\. Try again\./);
});
