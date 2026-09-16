import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const runtimeFeaturesSource = readFileSync(new URL('../ui/app/console/composition/ConsoleRuntimeFeatures.tsx', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/terminal/public.ts', import.meta.url), 'utf8');
const commandsSource = readFileSync(
  new URL('../ui/features/terminal/workspace/useTerminalTabCommands.ts', import.meta.url),
  'utf8',
);

test('terminal-tab commands preserve opaque identities, worktree scope, and existing-tab reuse', () => {
  assert.match(runtimeFeaturesSource, /useTerminalTabCommands/);
  assert.match(runtimeFeaturesSource, /useTerminalTabCommands\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?workspaceTabs: workspace\.workspaceTabs,[\s\S]*?\}\)/);
  assert.match(publicPortSource, /useTerminalTabCommands.*workspace\/useTerminalTabCommands/);
  assert.doesNotMatch(commandsSource, /shared\/ipc/);
  assert.match(commandsSource, /createTerminalSessionId\(\)/);
  assert.match(commandsSource, /terminalPromptSlotId\(thread\.id, agent\.id\)/);
  assert.match(commandsSource, /findTerminalAgentTab\(workspaceTabs\.tabs, thread\.id, agent\.id\)/);
  assert.match(commandsSource, /if \(existing\?\.kind === 'terminal'\) \{[\s\S]*?activateTab\(current, existing\.id\)[\s\S]*?return \{ threadId: thread\.id, slotId: existing\.slotId \}/);
  assert.match(commandsSource, /threadId: thread\.id,[\s\S]*?cwd: thread\.worktreePath,[\s\S]*?launch: \{ kind: 'agent', agentId: agent\.id, agentName: agent\.name, icon: agent\.icon, prompt \}/);
  assert.match(commandsSource, /threadId: activeThread\.id,[\s\S]*?cwd: activeThread\.worktreePath/);
});
