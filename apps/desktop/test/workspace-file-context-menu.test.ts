import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../ui/', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

test('the workspace root opens only its safe context actions', () => {
  const panel = read('features/workspace/right-panel/WorkspaceRightPanelFiles.tsx');
  const menu = read('features/workspace/files/components/WorkspaceFileContextMenu.tsx');
  const tree = read('features/workspace/files/components/WorkspaceFileTree.tsx');

  assert.match(panel, /const rootMenuTarget: WorkspaceFileMenuTarget \| null = rootPath/);
  assert.match(panel, /hasRootMenu=\{!!rootMenuTarget\}/);
  assert.match(panel, /if \(rootMenuTarget\) actions\.openFileMenu\(event, rootMenuTarget\);/);
  assert.match(panel, /if \(rootMenuTarget\) actions\.openFileMenuFromKeyboard\(event, rootMenuTarget\);/);
  assert.match(tree, /onContextMenu=\{hasRootMenu \? onRootContextMenu : undefined\}/);
  assert.match(tree, /onKeyDown=\{hasRootMenu \? onRootKeyDown : undefined\}/);
  assert.match(menu, /!target\.isRoot && <WorkspaceMenuRow label="Copy"/);
  assert.doesNotMatch(menu, /Find in Folder|find-in-folder/);
});

test('Open in Terminal opens a central shell tab for the selected directory', () => {
  const panel = read('features/workspace/right-panel/useWorkspaceRightPanelController.ts');
  const actions = read('features/workspace/files/useWorkspaceEntryActions.ts');
  const rightPanelRegion = read('app/console/composition/ConsoleRightPanelRegion.tsx');
  const pty = read('platform/tauri/terminal/pty.ts');

  // The right rail asks for a terminal; it no longer owns one. Feature
  // 2026-09-07-chat-and-terminal-agents retired the right-rail strip.
  assert.match(panel, /useWorkspaceEntryActions\(\{/);
  assert.match(actions, /case 'open-terminal': onOpenTerminal\(parentPath\); return;/);
  assert.doesNotMatch(panel, /TerminalStrip/);
  assert.match(rightPanelRegion, /onOpenTerminal=\{\(cwd\) =>/);
  assert.match(pty, /pty_create', \{ id, thread_id: threadId, cwd, cols, rows \}/);
});

test('a terminal agent launch carries an opaque id and nothing else', () => {
  const pty = read('platform/tauri/terminal/pty.ts');
  const runtime = read('features/terminal/runtime/terminalRuntime.ts');

  // The whole security posture of this feature is that the renderer cannot
  // supply a program, arguments, a directory, or an environment for an agent.
  // A first message may travel with the launch, but it is text: native code
  // owns which reviewed tokens carry it, and refuses one it cannot place.
  assert.match(pty, /pty_create_agent', \{\s*id,\s*thread_id: threadId,\s*agent_id: agentId,\s*cols,\s*rows,\s*prompt,\s*\}/);
  assert.doesNotMatch(pty, /pty_create_agent'[\s\S]{0,200}(program|args|cwd:|env)/);
  assert.match(
    runtime,
    /ptyCreateAgent\(wireId, threadId, launch\.agentId, cols, rows, launch\.prompt \?\? null\)/,
  );
});

test('switching terminal tabs attaches the selected xterm before paint', () => {
  const pane = read('features/terminal/components/TerminalPane.tsx');

  assert.match(
    pane,
    /useLayoutEffect\(\(\) => \{[\s\S]*?dockTerminalView\(record, container\);/,
    'passive attachment leaves the previous terminal visible after its tab is no longer active',
  );
});

test('workspace selectors remain open while their contents scroll', () => {
  const menu = read('features/workspace/components/WorkspacePopoverMenu.tsx');

  // A captured scroll listener used to dismiss every selector, including when
  // a trackpad scrolled the selector itself. Pointer movement and internal
  // scrolling must never be interpreted as an outside dismissal.
  assert.doesNotMatch(menu, /addEventListener\('scroll',\s*dismissOnScroll/);
  assert.doesNotMatch(menu, /removeEventListener\('scroll',\s*dismissOnScroll/);
});
