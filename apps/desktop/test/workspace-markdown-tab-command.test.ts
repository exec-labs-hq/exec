import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/workspace/public.ts', import.meta.url), 'utf8');
const commandSource = readFileSync(
  new URL('../ui/features/workspace/documents/useMarkdownTabCommands.ts', import.meta.url),
  'utf8',
);

test('Markdown creation stays an unsaved active-workspace draft behind the Workspace public port', () => {
  assert.match(workspaceCommandsSource, /useMarkdownTabCommands/);
  assert.match(workspaceCommandsSource, /const \{ createMarkdownTab \} = useMarkdownTabCommands\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,/);
  assert.match(publicPortSource, /useMarkdownTabCommands/);
  assert.match(commandSource, /if \(!activeThread\) return;/);
  assert.match(commandSource, /setWorkspaceTabs\(\(current\) => openDraftMarkdownTab\(current, activeThread\.id\)\);/);
  assert.match(commandSource, /setRouteDirect\('live'\);/);
  assert.doesNotMatch(commandSource, /createMarkdownWorkspaceFile|writeWorkspaceFile|renameMarkdownWorkspaceFile/);
});
