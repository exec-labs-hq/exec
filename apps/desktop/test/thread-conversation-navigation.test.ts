import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(
  new URL('../ui/features/conversations/public.ts', import.meta.url),
  'utf8',
);
const navigationSource = readFileSync(
  new URL('../ui/features/conversations/workspace/useThreadConversationNavigation.ts', import.meta.url),
  'utf8',
);

test('cross-thread saved conversations wait for their destination worktree', () => {
  assert.match(workspaceCommandsSource, /useThreadConversationNavigation/);
  assert.match(workspaceCommandsSource, /const \{ openThreadConversation \} = useThreadConversationNavigation\(\{[\s\S]*?activeThreadId: workspace\.activeThreadId,[\s\S]*?activeThreadIdRef: workspace\.activeThreadIdRef,[\s\S]*?navigate: shell\.navigate,[\s\S]*?openSavedConversation: conversation\.openSavedConversation,[\s\S]*?pendingThreadConversationRef: root\.pendingWorkerConversationRef,[\s\S]*?\}\)/);
  assert.match(publicPortSource, /useThreadConversationNavigation.*workspace\/useThreadConversationNavigation/);
  assert.doesNotMatch(navigationSource, /shared\/ipc/);
  assert.doesNotMatch(navigationSource, /openHarnessConversation|warmManagedConversationWhenIdle|resumeManagedConversation/);
  assert.match(navigationSource, /if \(activeThreadIdRef\.current === threadId\) \{[\s\S]*?void openSavedConversation\(\{ conversationId \}\);[\s\S]*?return;/);
  assert.match(navigationSource, /pendingThreadConversationRef\.current = \{ threadId, conversationId \};[\s\S]*?navigate\(`thread:\$\{threadId\}`\);/);

  const effect = navigationSource.slice(navigationSource.indexOf('useEffect'));
  const clearAt = effect.indexOf('pendingThreadConversationRef.current = null');
  const openAt = effect.indexOf('openSavedConversation({ conversationId: pending.conversationId })');
  assert.match(effect, /if \(pending && pending\.threadId === activeThreadId\) \{/);
  assert.ok(clearAt >= 0 && clearAt < openAt, 'the pending request clears before opening exactly once');
  assert.match(effect, /\}, \[activeThreadId\]\);/);
});
