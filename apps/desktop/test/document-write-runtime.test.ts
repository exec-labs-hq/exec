import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const compositionSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleDocumentRuntime.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(
  new URL('../ui/features/workspace/public.ts', import.meta.url),
  'utf8',
);
const runtimeSource = readFileSync(
  new URL('../ui/features/workspace/documents/hooks/useDocumentWriteRuntime.ts', import.meta.url),
  'utf8',
);
const destructiveActionsSource = readFileSync(
  new URL('../ui/features/projects/hooks/useDestructiveWorkspaceActions.ts', import.meta.url),
  'utf8',
);

test('Markdown writes and document-agent worktree settlement have one final owner', () => {
  assert.match(publicPortSource, /useDocumentWriteRuntime.*documents\/hooks\/useDocumentWriteRuntime/);
  assert.match(compositionSource, /useDocumentWriteRuntime/);
  assert.match(compositionSource, /const documentRuntime = useDocumentWriteRuntime\(\{[\s\S]*?actions: \{[\s\S]*?activeThreadId: workspace\.activeThreadId,[\s\S]*?activeThreadIdRef: workspace\.activeThreadIdRef,[\s\S]*?openThreadWorkspace: workspace\.openThreadWorkspace,[\s\S]*?setChangesVersion: root\.setChangesVersion,[\s\S]*?setFilesVersion: root\.setFilesVersion,[\s\S]*?\},[\s\S]*?tabs: \{ current: workspace\.workspaceTabsRef, setCurrent: workspace\.setWorkspaceTabs \},[\s\S]*?\}\);/);
  assert.match(compositionSource, /useDestructiveWorkspaceActions\(\{[\s\S]*?document: \{ settleForThreads: documentRuntime\.documentAgentRef\.current\.settleForThreads \}/);
  assert.doesNotMatch(compositionSource, /markdownWriteQueues|queueMarkdownWrite|writeMarkdownDocument/);
  assert.doesNotMatch(runtimeSource, /console\/|shared\/ipc/);

  assert.match(runtimeSource, /const previous = queue\.get\(tabId\) \?\? Promise\.resolve\(\);[\s\S]*?previous\.catch\(\(\) => undefined\)\.then\(write\)/);
  assert.match(runtimeSource, /const tail = admitted\.catch\(\(\) => undefined\)\.then\(\(\) => \{[\s\S]*?if \(queue\.get\(tabId\) === tail\) queue\.delete\(tabId\);/);

  const write = runtimeSource.slice(runtimeSource.indexOf('const writeMarkdownDocument'));
  const saveAt = write.indexOf('await writeWorkspaceFile(sourcePath, content, metadata.modifiedAt)');
  const renameAt = write.indexOf('await renameMarkdownWorkspaceFile(tab.threadId, sourcePath, title)');
  assert.ok(saveAt >= 0 && saveAt < renameAt, 'a requested save must settle before renaming its path');
  const savePatch = write.slice(saveAt, write.indexOf('setChangesVersion', saveAt));
  assert.match(savePatch, /savedContent: content,/);
  assert.doesNotMatch(savePatch, /\n\s*content:/, 'newer typing must remain dirty after an older save settles');
  assert.match(runtimeSource, /queueWrite: queueMarkdownWrite,/);
  assert.match(runtimeSource, /documentAgentRef\.current\.stop\(\);[\s\S]*?\}, \[activeThreadId\]\);/);
  assert.match(destructiveActionsSource, /await document\.settleForThreads\(doomedThreadIds\)/);
});
