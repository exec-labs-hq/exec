import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const rightPanelSource = readFileSync(
  new URL('../ui/console/RightPanel.tsx', import.meta.url),
  'utf8',
);
const conversationsSource = readFileSync(
  new URL('../ui/console/ConversationsPane.tsx', import.meta.url),
  'utf8',
);
const mainSource = readFileSync(
  new URL('../ui/console/main.tsx', import.meta.url),
  'utf8',
);
const iconsSource = readFileSync(
  new URL('../ui/shared/icons.ts', import.meta.url),
  'utf8',
);

test('the right panel exposes only the four supported destinations', () => {
  const renderedTabs = [...rightPanelSource.matchAll(/<TabBtn id="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.deepEqual(renderedTabs, ['all', 'search', 'changes', 'conversations']);
  assert.doesNotMatch(rightPanelSource, /\| 'review'|id="review"|CheckGlyph/);
});

test('the Conversations destination uses the shared history glyph', () => {
  assert.match(iconsSource, /export const ConversationsGlyph: IconType = History;/);
  assert.doesNotMatch(iconsSource, /export const ConversationsGlyph: IconType = MessageSquare;/);
});

test('the Conversations pane uses the approved readable row geometry', () => {
  assert.match(conversationsSource, /const ROW_HEIGHT = 58;/);
  assert.match(conversationsSource, /h-11/);
  assert.doesNotMatch(
    conversationsSource,
    /uppercase tracking-\[/,
    'the Conversations heading must use sentence case and normal tracking',
  );
});

test('file and diff loading never stringify structured native errors', () => {
  const workspaceLoadRegion = mainSource.slice(
    mainSource.indexOf('const openWorkspaceFile'),
    mainSource.indexOf('const openUnsavedWorkspaceChange'),
  );
  assert.match(workspaceLoadRegion, /error: errorMessage\(error\)/);
  assert.doesNotMatch(workspaceLoadRegion, /String\(error\)/);
});

test('change rows render one semantic status without line-delta counters', () => {
  assert.match(rightPanelSource, /visibleGitStatus\(change\.status\)/);
  assert.doesNotMatch(rightPanelSource, /change\.additions|change\.deletions/);
});

test('the visible Changes pane owns bounded working-tree revalidation', () => {
  assert.match(rightPanelSource, /createGitStatusRefreshController\(\{/);
  assert.match(rightPanelSource, /intervalMs: GIT_REFRESH_INTERVAL_MS/);
  assert.match(rightPanelSource, /if \(document\.hidden\) controller\.pause\(\)/);
  assert.match(rightPanelSource, /aria-label="Refresh working tree"/);
});
