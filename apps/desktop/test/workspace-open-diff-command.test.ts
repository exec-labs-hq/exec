import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/workspace/public.ts', import.meta.url), 'utf8');
const commandSource = readFileSync(
  new URL('../ui/features/workspace/diffs/useOpenWorkspaceDiff.ts', import.meta.url),
  'utf8',
);

test('Workspace diff opening preserves Git basis, deleted-file, tab, and split-state behavior', () => {
  assert.match(workspaceCommandsSource, /useOpenWorkspaceDiff/);
  assert.match(workspaceCommandsSource, /const \{ openWorkspaceDiff \} = useOpenWorkspaceDiff\(\{[\s\S]*?activeRepository: workspace\.activeRepository,[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,/);
  assert.match(publicPortSource, /useOpenWorkspaceDiff/);
  assert.match(commandSource, /entities\/workspace\/model\/files\.js/);
  assert.match(commandSource, /entities\/workspace-tab\/model\/diff-tabs\.js/);
  assert.match(commandSource, /platform\/tauri\/files\/content\.js/);
  assert.match(commandSource, /platform\/tauri\/git\/workspace\.js/);
  assert.doesNotMatch(commandSource, /shared\/ipc/);
  assert.match(commandSource, /if \(!activeThread\) return;/);
  assert.match(commandSource, /openDiffTab\(current, \{\s+name, path, relPath: change\.path, worktreePath: activeThread\.worktreePath,/);
  assert.match(commandSource, /change\.status === 'D'\s+\? Promise\.resolve\(\{ content: '', language: 'plaintext' \}\)/);
  assert.match(commandSource, /basis === 'base' && activeRepository\s+\? getGitFileAtBase\(activeThread\.worktreePath, activeRepository\.baseBranch, originalPath\)\s+: getGitFileAtHead\(activeThread\.worktreePath, originalPath\)/);
  assert.match(commandSource, /original: original \?\? '', content: loaded\.content, savedContent: loaded\.content,/);
  assert.match(commandSource, /language: loaded\.language, dirty: false, error: null,/);
  assert.match(commandSource, /error: errorMessage\(error\),/);
  assert.doesNotMatch(commandSource, /setWorkspaceSplit|setPendingWorkspaceSplitFile|moveWorkspaceTabToSplit/);
});
