import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const composerRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleComposerRuntime.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(
  new URL('../ui/features/conversations/public.ts', import.meta.url),
  'utf8',
);
const ensureSource = readFileSync(
  new URL('../ui/features/conversations/workspace/useEnsureHarnessSession.ts', import.meta.url),
  'utf8',
);

test('workspace session ensuring resolves one immutable target before seeding its tab', () => {
  assert.match(composerRuntimeSource, /useEnsureHarnessSession/);
  assert.match(composerRuntimeSource, /const \{ ensureHarnessSession, startFreshHarnessSession \} = useEnsureHarnessSession\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?composerOwnerTab: conversation\.composerOwnerTab,[\s\S]*?harnessReadyByConversation: root\.harnessReadyByConversation,[\s\S]*?resumeManagedConversation: conversation\.resumeManagedConversation,[\s\S]*?setRestoredConversationSnapshots: root\.setRestoredConversationSnapshots,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?\}\)/);
  assert.match(publicPortSource, /useEnsureHarnessSession.*workspace\/useEnsureHarnessSession/);
  assert.match(ensureSource, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/harness\/sessions\.js'/);
  assert.doesNotMatch(ensureSource, /console\/session-target|shared\/ipc|sendHarnessText/);
  assert.match(ensureSource, /if \(!activeThread\) throw new Error\('Choose an active worktree before starting a coding conversation\.'\)/);
  assert.match(ensureSource, /resolveSessionTarget\(request, \{[\s\S]*?conversationId: chat\.sessionId,[\s\S]*?harnessId: chat\.harnessId,[\s\S]*?selectedModelId: chat\.selectedModelId,/);
  assert.match(ensureSource, /if \(target\.kind === 'resume'\) \{[\s\S]*?harnessReadyByConversation\.current\[target\.conversationId\][\s\S]*?return resumeManagedConversation\(target\.conversationId\);/);
  assert.match(ensureSource, /if \(chat\.sessionId\) chat = createUntitledChat\(activeThread\.id\);[\s\S]*?createHarnessSession\(activeThread\.id, target\.harnessId, target\.modelId\)/);

  const ensureAction = ensureSource.slice(ensureSource.indexOf('const ensureHarnessSession'));
  const snapshotAt = ensureAction.indexOf('setRestoredConversationSnapshots');
  const tabAt = ensureAction.lastIndexOf('setWorkspaceTabs');
  assert.ok(snapshotAt >= 0 && snapshotAt < tabAt, 'the native snapshot must exist before its tab is bound');
  assert.match(ensureAction, /const hasChat = current\.tabs\.some\(\(tab\) => tab\.id === chat\.id\);[\s\S]*?return bindHarnessChat\(withChat, chat\.id, \{/);
});
