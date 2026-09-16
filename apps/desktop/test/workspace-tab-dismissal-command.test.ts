import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceCommandsSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/workspace/public.ts', import.meta.url), 'utf8');
const dismissalSource = readFileSync(
  new URL('../ui/features/workspace/tabs/useWorkspaceTabDismissal.ts', import.meta.url),
  'utf8',
);

test('Workspace tab dismissal preserves dirty confirmation, voice release, and detached conversation behavior', () => {
  assert.match(workspaceCommandsSource, /useWorkspaceTabDismissal/);
  assert.match(workspaceCommandsSource, /const \{ dismissWorkspaceTabs \} = useWorkspaceTabDismissal\(\{ workspaceTabs: workspace\.workspaceTabs \}\);/);
  assert.match(publicPortSource, /useWorkspaceTabDismissal/);
  assert.match(dismissalSource, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/voice\.js';/);
  assert.doesNotMatch(dismissalSource, /shared\/ipc/);
  assert.match(dismissalSource, /tab\.kind === 'markdown' && tab\.content !== tab\.savedContent/);
  assert.match(dismissalSource, /Discard unsaved changes to \$\{subject\}\?/);
  assert.match(dismissalSource, /if \(!window\.confirm\(`Discard unsaved changes to \$\{subject\}\?`\)\) return false;/);
  assert.match(dismissalSource, /if \(idSet\.has\(workspaceTabs\.activeId\)\) void releaseVoiceInput\(\);/);
  assert.match(dismissalSource, /const dismissal = chatTabDismissal\(tab\);[\s\S]*?if \(dismissal\.unbindVoice\) void unbindVoiceConversation\(tab\.sessionId\);/);
  assert.match(dismissalSource, /return true;/);
});
