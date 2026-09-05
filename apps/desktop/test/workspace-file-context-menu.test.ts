import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../ui/', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

test('the workspace root opens only its safe context actions', () => {
  const panel = read('console/RightPanel.tsx');
  const menu = read('console/WorkspaceFileContextMenu.tsx');

  assert.match(panel, /const rootMenuTarget: WorkspaceFileMenuTarget \| null = rootPath/);
  assert.match(panel, /onContextMenu=\{rootMenuTarget \? \(event\) => openFileMenu\(event, rootMenuTarget\) : undefined\}/);
  assert.match(panel, /onKeyDown=\{rootMenuTarget \? \(event\) => openFileMenuFromKeyboard\(event, rootMenuTarget\) : undefined\}/);
  assert.match(menu, /!target\.isRoot && <WorkspaceMenuRow label="Copy"/);
  assert.doesNotMatch(menu, /Find in Folder|find-in-folder/);
});

test('Open in Terminal requests a selected-directory terminal-bar session', () => {
  const panel = read('console/RightPanel.tsx');
  const strip = read('console/editor/TerminalStrip.tsx');
  const pty = read('shared/ipc.ts');

  assert.match(panel, /setTerminalOpenRequest\(\{ id: \+\+terminalOpenRequestId\.current, cwd: parentPath \}\)/);
  assert.match(strip, /openRequest: \{ id: number; cwd: string \} \| null/);
  assert.match(strip, /add\(openRequest\.cwd\)/);
  assert.match(pty, /pty_create', \{ id, thread_id: threadId, cwd, cols, rows \}/);
});
