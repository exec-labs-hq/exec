import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/workspace/public.ts', import.meta.url), 'utf8');
const commandSource = readFileSync(
  new URL('../ui/features/workspace/files/useOpenWorkspaceFile.ts', import.meta.url),
  'utf8',
);

test('Workspace file opening preserves split intent, metadata branching, and Markdown request fencing', () => {
  assert.match(workspaceCommandsSource, /useOpenWorkspaceFile/);
  assert.match(workspaceCommandsSource, /const \{ openWorkspaceFile, resolveWorkspaceFileLink \} = useOpenWorkspaceFile\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?activeThreadIdRef: workspace\.activeThreadIdRef,[\s\S]*?setPendingWorkspaceSplitFile: workspace\.setPendingWorkspaceSplitFile,[\s\S]*?setRepositoryFlowError: shell\.setRepositoryFlowError,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?workspaceTabs: workspace\.workspaceTabs,/);
  assert.match(publicPortSource, /useOpenWorkspaceFile/);
  assert.match(commandSource, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/files\/content\.js';/);
  assert.doesNotMatch(commandSource, /shared\/ipc/);
  assert.match(commandSource, /setPendingWorkspaceSplitFile\(options\.split \? \{ path: file\.path, side: options\.split \} : null\);/);
  assert.match(commandSource, /setWorkspaceTabs\(\(current\) => activateTab\(current, existing\.id\)\);/);
  assert.match(commandSource, /const isMarkdown = \/\\\.md\$\/i\.test\(file\.name\);/);
  assert.match(commandSource, /if \(!threadId\) \{\s+setPendingWorkspaceSplitFile\(null\);\s+return;/);
  assert.match(commandSource, /if \(metadata\.mode !== 'editable'\) \{[\s\S]*?readOnly: true,[\s\S]*?dirty: false,/);
  assert.match(commandSource, /const loaded = await readWorkspaceFile\(file\.path\);\s+if \(threadId !== activeThreadIdRef\.current\) return;\s+setWorkspaceTabs\(\(current\) => openMarkdownTab/);
  assert.match(commandSource, /savedContent: loaded\.content,[\s\S]*?readOnly: false,/);
  assert.match(commandSource, /setPendingWorkspaceSplitFile\(null\);\s+setRepositoryFlowError\(errorMessage\(error\)\);/);
  assert.match(commandSource, /error: errorMessage\(error\),/);
});
