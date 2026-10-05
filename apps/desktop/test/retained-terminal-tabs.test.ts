import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const lifecycleSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleConversationLifecycle.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(new URL('../ui/features/terminal/public.ts', import.meta.url), 'utf8');
const retentionSource = readFileSync(
  new URL('../ui/features/terminal/runtime/useRetainedTerminalTabs.ts', import.meta.url),
  'utf8',
);

test('terminal retention prioritizes active workspace tabs without taking lifecycle ownership', () => {
  assert.match(lifecycleSource, /useRetainedTerminalTabs/);
  assert.match(lifecycleSource, /useRetainedTerminalTabs\(\{[\s\S]*?activeThreadId: workspace\.activeThreadId,[\s\S]*?workspaceTabs: workspace\.workspaceTabs,[\s\S]*?workspaceTabsByThreadRef: workspace\.workspaceTabsByThreadRef,[\s\S]*?\}\)/);
  assert.match(publicPortSource, /useRetainedTerminalTabs.*runtime\/useRetainedTerminalTabs/);
  assert.match(retentionSource, /useTerminalTabRetention/);
  assert.doesNotMatch(retentionSource, /shared\/ipc|terminalOwner\.|\.release\(/);

  const activeAt = retentionSource.indexOf('for (const tab of workspaceTabs.tabs)');
  const backgroundAt = retentionSource.indexOf('Object.values(workspaceTabsByThreadRef.current)');
  assert.ok(activeAt >= 0 && activeAt < backgroundAt, 'active workspace terminals must be selected first');
  assert.match(retentionSource, /const key = `\$\{tab\.threadId\}:\$\{tab\.slotId\}`/);
  assert.match(retentionSource, /threadId: tab\.threadId,[\s\S]*?slotId: tab\.slotId,[\s\S]*?cwd: tab\.cwd,[\s\S]*?launch: tab\.launch/);
  assert.match(retentionSource, /tab\.launch\.kind !== 'shell'/);
  assert.match(retentionSource, /activeShells\.slice\(-MAX_RETAINED_TERMINALS\)/);
  assert.match(retentionSource, /backgroundShells\.slice\(-remainingSlots\)/);
  assert.match(retentionSource, /return \[\.\.\.agents, \.\.\.cappedActive, \.\.\.cappedBackground\]/);
});
