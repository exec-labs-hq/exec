import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/orchestration/public.ts', import.meta.url), 'utf8');
const workerTabsSource = readFileSync(
  new URL('../ui/features/orchestration/workspace/useDelegatedWorkerTabs.ts', import.meta.url),
  'utf8',
);

test('delegated workers open as retryable background ordinary chats', () => {
  assert.match(workspaceCommandsSource, /useDelegatedWorkerTabs/);
  assert.match(workspaceCommandsSource, /useDelegatedWorkerTabs\(\{[\s\S]*?activeThreadId: workspace\.activeThreadId,[\s\S]*?orchestrationRunsByThread: root\.orchestrationRunsByThread,[\s\S]*?setRestoredConversationSnapshots: root\.setRestoredConversationSnapshots,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?warmManagedConversationWhenIdle: conversation\.warmManagedConversationWhenIdle,[\s\S]*?workspaceTabsRef: workspace\.workspaceTabsRef,[\s\S]*?\}\)/);
  assert.match(publicPortSource, /useDelegatedWorkerTabs.*workspace\/useDelegatedWorkerTabs/);
  assert.doesNotMatch(workerTabsSource, /shared\/ipc/);
  assert.match(workerTabsSource, /orchestrationRunsByThread\.get\(activeThreadId\)/);
  assert.match(workerTabsSource, /await openHarnessConversation\(worker\.conversationId\)/);
  assert.match(workerTabsSource, /if \(cancelled\) return;/);
  assert.match(workerTabsSource, /delegation: \{ workerId: worker\.id, roleName: worker\.roleName \}/);
  assert.match(workerTabsSource, /\{ activate: false \}/);
  const tabAt = workerTabsSource.indexOf('openStoredChatTab');
  const warmAt = workerTabsSource.indexOf('warmManagedConversationWhenIdle(snapshot.binding.id)');
  assert.ok(tabAt >= 0 && tabAt < warmAt, 'worker snapshot must be painted into a background tab before warming');
  assert.match(workerTabsSource, /catch \{\s*\/\/ A worker tab that cannot open yet is retried on the next snapshot\./);
});
