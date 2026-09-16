import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const view = read('../ui/features/conversations/transcript/components/HarnessThreadView.tsx');
const timeline = read('../ui/features/conversations/transcript/components/HarnessThreadTimeline.tsx');
const controller = read('../ui/features/conversations/transcript/hooks/useHarnessThreadView.ts');
const transcriptPort = read('../ui/features/conversations/transcript/public.ts');
const taskChat = read('../ui/features/tasks/components/LiveTaskChat.tsx');
const tabContent = read('../ui/features/workspace/components/WorkspaceTabContentAdapter.tsx');

test('the canonical Harness transcript is final-owned', () => {
  assert.ok(view.split('\n').length < 200);
  assert.ok(timeline.split('\n').length < 200);
  assert.ok(controller.split('\n').length < 200);
  assert.match(transcriptPort, /export \{ HarnessThreadView \} from '\.\/components\/HarnessThreadView\.js';/);
  for (const source of [view, timeline, controller]) assert.doesNotMatch(source, /console\//);
  assert.match(taskChat, /HarnessThreadView.*from '\.\.\/\.\.\/conversations\/transcript\/public\.js'/);
  assert.match(tabContent, /HarnessThreadView.*from '\.\.\/\.\.\/conversations\/transcript\/public\.js'/);
});

test('the final controller and views retain transcript paging, tail, marker, and callback contracts', () => {
  assert.match(controller, /onInitialSnapshotLoaded: \(\) => scrollToBottom\('instant'\)/);
  assert.match(controller, /visibleDeltaTails\(sync\.deltaTails, sync\.items, conversationId\)/);
  assert.match(controller, /pendingHarnessDecisions\(sync\.items\)/);
  assert.match(controller, /getHarnessConversationPageBefore\(conversationId, oldestSequence\)/);
  assert.match(controller, /scroller\.scrollTop \+= scroller\.scrollHeight - previousHeight/);
  assert.match(timeline, /const entryKey = transcriptEntryKey\(entry\)/);
  assert.match(timeline, /const trailing = markersAfterEntry\.get\(entryKey\)/);
  assert.match(timeline, /onOpenAttachment=\{onOpenAttachment\}/);
  assert.match(timeline, /onRespond=\{onRespond\}/);
  assert.match(view, /scrollPaddingBottom=\{surfaceBottomInset\(props\.bottomInset \?\? 0\)\}/);
  assert.match(view, /onRetryPersistence=\{props\.onReconnect \? \(\) => \{ void actions\.reconnect\(\); \} : undefined\}/);
});
