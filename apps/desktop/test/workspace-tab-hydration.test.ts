import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/workspace/public.ts', import.meta.url), 'utf8');
const fileHydrationSource = readFileSync(
  new URL('../ui/features/workspace/files/useWorkspaceFileTabHydration.ts', import.meta.url),
  'utf8',
);
const diffHydrationSource = readFileSync(
  new URL('../ui/features/workspace/diffs/useWorkspaceDiffTabHydration.ts', import.meta.url),
  'utf8',
);

test('active workspace tab hydration keeps cancellation, read-only, and late-result fences', () => {
  assert.match(workspaceCommandsSource, /useWorkspaceFileTabHydration\(\{[\s\S]*?activeRepository: workspace\.activeRepository,[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?setRepositoryFlowError: shell\.setRepositoryFlowError,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?workspaceTabs: workspace\.workspaceTabs,/);
  assert.match(workspaceCommandsSource, /useWorkspaceDiffTabHydration\(\{[\s\S]*?activeRepository: workspace\.activeRepository,[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?workspaceTabs: workspace\.workspaceTabs,/);
  assert.match(publicPortSource, /useWorkspaceFileTabHydration/);
  assert.match(publicPortSource, /useWorkspaceDiffTabHydration/);
  for (const source of [fileHydrationSource, diffHydrationSource]) {
    assert.match(source, /workspaceTabs\.tabs\.find\(\(tab\) => tab\.id === workspaceTabs\.activeId\)/);
    assert.match(source, /\}, \[workspaceTabs\.activeId, workspaceTabs\.tabs, activeThread, activeRepository\]\);/);
    assert.doesNotMatch(source, /shared\/ipc/);
  }
  assert.match(fileHydrationSource, /active\.kind === 'edit' && active\.content === null && !active\.error/);
  assert.match(fileHydrationSource, /metadata\.mode !== 'editable'[\s\S]*?readOnly: true,[\s\S]*?error: null,/);
  assert.match(fileHydrationSource, /readOnly: false,[\s\S]*?metadata,[\s\S]*?dirty: false,/);
  assert.match(fileHydrationSource, /active\.kind === 'markdown' && active\.path && active\.metadata === null/);
  assert.match(fileHydrationSource, /updateMarkdownTab\(current, tabId,/);
  assert.match(fileHydrationSource, /if \(!cancelled\) setRepositoryFlowError\(errorMessage\(error\)\);/);
  assert.match(diffHydrationSource, /active\.kind !== 'diff' \|\| active\.content !== null \|\| active\.error \|\| !activeThread/);
  assert.match(diffHydrationSource, /getGitFileAtHead\(activeThread\.worktreePath, relPath\)/);
  assert.match(diffHydrationSource, /original: orig \?\? '',[\s\S]*?error: null,/);
  assert.match(diffHydrationSource, /if \(cancelled\) return;[\s\S]*?error: errorMessage\(error\),/);
  assert.equal((fileHydrationSource.match(/let cancelled = false;/g) ?? []).length, 2);
  assert.equal((fileHydrationSource.match(/return \(\) => \{ cancelled = true; \};/g) ?? []).length, 2);
  assert.match(diffHydrationSource, /let cancelled = false;[\s\S]*?return \(\) => \{ cancelled = true; \};/);
});
