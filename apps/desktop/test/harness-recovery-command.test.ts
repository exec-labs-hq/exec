import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const root = new URL('..', import.meta.url);
const read = (path: string) => readFile(new URL(path, root), 'utf8');

test('Harness recovery starts an empty draft only for the active thread', async () => {
  const [composition, publicPort, command] = await Promise.all([
    read('ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts'),
    read('ui/features/conversations/public.ts'),
    read('ui/features/conversations/workspace/useHarnessRecoveryCommands.ts'),
  ]);

  assert.match(composition, /useHarnessRecoveryCommands,/);
  assert.match(composition, /from '\.\.\/\.\.\/\.\.\/\.\.\/features\/conversations\/public\.js'/);
  assert.match(composition, /const \{ startNewHarnessChat \} = useHarnessRecoveryCommands\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?\}\)/s);
  assert.match(publicPort, /useHarnessRecoveryCommands.*workspace\/useHarnessRecoveryCommands/);
  assert.match(command, /const threadId = targetThreadId \?\? activeThread\?\.id;/);
  assert.match(command, /if \(!threadId\) return/);
  assert.match(command, /addHarnessDraftChat\(current, \{\s*threadId,\s*harnessId,\s*selectedModelId,\s*\}\)/s);
  assert.match(command, /setRouteDirect\('live'\)/);
  assert.match(command, /entities\/workspace-tab\/model\/chat-tabs/);
  assert.doesNotMatch(command, /shared\/ipc|sessionId|transcript|setRepositoryFlowError|errorMessage/);
});
