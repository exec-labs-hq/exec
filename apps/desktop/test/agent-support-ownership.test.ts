import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const publicPort = read('features/agents/public.ts');
const harnessIcon = read('features/agents/HarnessIcon.tsx');
const inventory = read('features/agents/harness-inventory.ts');
const lastChatAgent = read('features/agents/last-chat-agent.ts');
const composerTarget = read('features/conversations/composer/hooks/useComposerTarget.ts');
const tabIcon = read('features/workspace/tabs/WorkspaceTabStripIcon.tsx');

test('Agent support owners are final-only', () => {
  const finalSources = [harnessIcon, inventory, lastChatAgent];

  for (const source of finalSources) {
    assert.ok(source.split('\n').length < 200);
    assert.doesNotMatch(source, /console\//);
  }
  assert.match(publicPort, /from '\.\/HarnessIcon\.js'/);
  assert.match(publicPort, /from '\.\/harness-inventory\.js'/);
  assert.match(publicPort, /from '\.\/last-chat-agent\.js'/);
});

test('Agent support retains its icon, readiness, and preference contracts', () => {
  assert.match(harnessIcon, /const ASSET_REVISION = '20260911-3'/);
  assert.match(harnessIcon, /src=\{`\/harness-assets\/\$\{file\}\?v=\$\{ASSET_REVISION\}`\}/);
  assert.match(harnessIcon, /aria-hidden=\{label \? undefined : true\}/);
  assert.match(inventory, /useSyncExternalStore/);
  assert.match(inventory, /item\.readiness === 'ready' && item\.enabled === true/);
  assert.match(inventory, /export function resetReadyHarnesses/);
  assert.match(lastChatAgent, /const STORAGE_KEY = 'exec\.lastChatAgent'/);
  assert.match(lastChatAgent, /try \{/);
  assert.match(lastChatAgent, /catch \{/);
});

test('final Composer and Workspace tab consumers use the Agent public port', () => {
  assert.match(composerTarget, /from '\.\.\/\.\.\/\.\.\/agents\/public\.js'/);
  assert.doesNotMatch(composerTarget, /console\/(?:harness-inventory|last-chat-agent)/);
  assert.match(tabIcon, /from '\.\.\/\.\.\/agents\/public\.js'/);
  assert.doesNotMatch(tabIcon, /console\/HarnessIcon/);
});
