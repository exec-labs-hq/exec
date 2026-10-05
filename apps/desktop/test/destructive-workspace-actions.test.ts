import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const documentRuntime = read('../ui/app/console/composition/runtime/useConsoleDocumentRuntime.ts');
const shellRegion = read('../ui/app/console/composition/ConsoleShellRegion.tsx');
const projectsPublic = read('../ui/features/projects/public.ts');
const actions = read('../ui/features/projects/hooks/useDestructiveWorkspaceActions.ts');

test('destructive workspace actions settle documents before releasing archive and project state', () => {
  assert.match(projectsPublic, /useDestructiveWorkspaceActions/);
  assert.match(documentRuntime, /const destructive = useDestructiveWorkspaceActions\(\{[\s\S]*?document: \{ settleForThreads: documentRuntime\.documentAgentRef\.current\.settleForThreads \},[\s\S]*?terminal: \{ closeThread: closeTerminalThread \},[\s\S]*?voice: \{ release: root\.voice\.actions\.release, unbindConversation: unbindVoiceConversation \},/);
  assert.match(shellRegion, /onRemoveThread: \(threadId\) => void document\.archiveThread\(threadId\)/);
  assert.match(shellRegion, /onDeleteRepository=\{\(repositoryId\) => void document\.deleteProject\(repositoryId\)\}/);
  assert.doesNotMatch(documentRuntime, /const releaseDoomedWorktrees|const removeThread|const handleDeleteRepository/);
  assert.doesNotMatch(actions, /console\/|shared\/ipc/);

  const release = actions.slice(actions.indexOf('const releaseDoomedWorktrees'));
  const settled = release.indexOf('await document.settleForThreads(doomedThreadIds)');
  const refusal = release.indexOf('An agent is still working in this workspace. Stop it and try again.');
  const leave = release.indexOf('await navigation.confirmLeave()');
  const unmount = release.indexOf("navigation.setRouteDirect('home')");
  assert.ok(settled >= 0 && settled < refusal && refusal < leave && leave < unmount);

  const archive = actions.slice(actions.indexOf('const archiveThread'));
  assert.doesNotMatch(archive, /window\.confirm/);
  const archiveButton = read('../ui/features/navigation/sidebar/SidebarArchiveButton.tsx');
  assert.match(archiveButton, /<AlertDialog/);
  assert.match(archiveButton, /onAction=\{\(\) => \{[\s\S]*?onArchive\(thread\.id\);/);
  assert.match(archive, /await releaseDoomedWorktrees\(new Set\(\[threadId\]\)\);[\s\S]*?await terminal\.closeThread\(threadId\);[\s\S]*?await operations\.runOperation\(await startArchiveThreadWorktree\(threadId\)\);/);
  assert.match(archive, /void voice\.unbindConversation\(conversationId\);[\s\S]*?void voice\.release\(\);/);
  assert.match(archive, /error\.name === 'cancelled'/);

  const deletion = actions.slice(actions.indexOf('const deleteProject'));
  assert.match(deletion, /await releaseDoomedWorktrees\(removedThreadIds\) === 'refused'\) return;[\s\S]*?await terminal\.closeThread\(threadId\);[\s\S]*?await deleteRepository\(repositoryId\);/);
  assert.match(deletion, /delete workspace\.tabsByThreadRef\.current\[threadId\];[\s\S]*?removeStoredWorkspaceTabs\(threadId\);/);
  assert.match(deletion, /workspace\.setActiveThreadId\(null\);[\s\S]*?workspace\.setTabs\(emptyWorkspaceTabs\(\)\);[\s\S]*?navigation\.setRouteDirect\('home'\);/);
});
