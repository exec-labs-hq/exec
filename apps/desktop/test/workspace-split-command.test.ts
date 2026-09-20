import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/workspace/public.ts', import.meta.url), 'utf8');
const commandSource = readFileSync(
  new URL('../ui/features/workspace/tabs/useWorkspaceSplitCommands.ts', import.meta.url),
  'utf8',
);

test('Workspace split preserves Goal refusal, usable primary replacement, and rail reset', () => {
  assert.match(workspaceCommandsSource, /useWorkspaceSplitCommands/);
  assert.match(workspaceCommandsSource, /const \{ moveWorkspaceTabToSplit \} = useWorkspaceSplitCommands\(\{[\s\S]*?activeThreadId: workspace\.activeThreadId,[\s\S]*?setWorkspaceRailVisibility: workspace\.setWorkspaceRailVisibility,[\s\S]*?setWorkspaceSplit: workspace\.setWorkspaceSplit,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?workspaceTabsRef: workspace\.workspaceTabsRef,/);
  assert.match(publicPortSource, /useWorkspaceSplitCommands/);
  assert.match(commandSource, /from '\.\.\/\.\.\/\.\.\/entities\/workspace-tab\/model\/chat-tabs\.js';/);
  assert.match(commandSource, /from '\.\.\/\.\.\/\.\.\/entities\/workspace-tab\/model\/state\.js';/);
  assert.doesNotMatch(commandSource, /shared\/ipc/);
  assert.match(commandSource, /if \(!movingTab \|\| movingTab\.kind === 'goal'\) return;/);
  const replacement = commandSource.indexOf('const replacement =');
  const update = commandSource.indexOf('setWorkspaceTabs((current) => {');
  assert.ok(replacement >= 0 && replacement < update, 'replacement must be precomputed before the React updater');
  assert.match(commandSource, /current\.tabs\.length === 1 && current\.tabs\[0\]\?\.id === id/);
  assert.match(commandSource, /\{ tabs: \[\.\.\.current\.tabs, replacement\], activeId: replacement\.id \}/);
  assert.match(commandSource, /if \(withPrimary\.activeId !== id\) return withPrimary;/);
  assert.match(commandSource, /return fallback \? activateTab\(withPrimary, fallback\.id\) : withPrimary;/);
  assert.match(commandSource, /setWorkspaceSplit\(\{ tabId: id, side \}\);/);
  assert.match(commandSource, /setWorkspaceRailVisibility\(\{\s+sidebarOpen: true,\s+filesPanelOpen: false,/);
});
