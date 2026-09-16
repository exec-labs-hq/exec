import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/workspace/public.ts', import.meta.url), 'utf8');
const hookSource = readFileSync(
  new URL('../ui/features/workspace/files/usePendingSplitFile.ts', import.meta.url),
  'utf8',
);

test('pending file splits wait for the created tab, then clear and move it by path', () => {
  assert.match(workspaceCommandsSource, /usePendingSplitFile/);
  assert.match(workspaceCommandsSource, /usePendingSplitFile\(\{[\s\S]*?moveWorkspaceTabToSplit,[\s\S]*?pendingWorkspaceSplitFile: workspace\.pendingWorkspaceSplitFile,[\s\S]*?setPendingWorkspaceSplitFile: workspace\.setPendingWorkspaceSplitFile,[\s\S]*?workspaceTabs: workspace\.workspaceTabs,/);
  assert.match(publicPortSource, /usePendingSplitFile/);
  assert.doesNotMatch(hookSource, /shared\/ipc/);
  assert.match(hookSource, /if \(!pendingWorkspaceSplitFile\) return;/);
  assert.match(hookSource, /workspaceTabs\.tabs\.find\([\s\S]*?item\.kind === 'edit' \|\| item\.kind === 'markdown'[\s\S]*?item\.path === pendingWorkspaceSplitFile\.path,/);
  assert.match(hookSource, /if \(!tab\) return;/);
  assert.match(hookSource, /setPendingWorkspaceSplitFile\(null\);\s+moveWorkspaceTabToSplit\(tab\.id, pendingWorkspaceSplitFile\.side\);/);
  assert.match(hookSource, /\}, \[pendingWorkspaceSplitFile, workspaceTabs\]\);/);
});
