import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const workspaceCommands = read('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts');
const action = read('../ui/features/reviews/composer/useReviewFindingComposerAction.ts');
const opening = read('../ui/features/reviews/workspace/useOpenReviewFinding.ts');
const publicPort = read('../ui/features/reviews/public.ts');

test('a review finding requests one focused composer turn without selecting a harness or model', () => {
  assert.match(workspaceCommands, /useReviewFindingComposerAction/);
  assert.match(workspaceCommands, /useReviewFindingComposerAction\(\{[\s\S]*?setComposerContext: conversation\.setComposerContext,[\s\S]*?setComposerSubmitRequest: conversation\.setComposerSubmitRequest,[\s\S]*?setVoiceMode: root\.voice\.actions\.setVoiceMode,[\s\S]*?setWorkspaceComposerFocusRequest: conversation\.setWorkspaceComposerFocusRequest,[\s\S]*?\}\)/);
  assert.match(publicPort, /useReviewFindingComposerAction.*composer\/useReviewFindingComposerAction/);
  assert.doesNotMatch(action, /shared\/ipc/);
  assert.match(action, /finding\.group[\s\S]*?reviewFindingGroupContext\(finding\.group\)[\s\S]*?: reviewFindingContext\(finding\.comment\)/);
  assert.match(action, /current\.some\(\(known\) => known\.id === item\.id\)/);
  assert.match(action, /setVoiceMode\(false\)/);
  assert.match(action, /id: \(current\?\.id \?\? 0\) \+ 1,[\s\S]*?text: FIX_REVIEW_FINDING_PROMPT/);
  assert.match(action, /setWorkspaceComposerFocusRequest\(\(request\) => request \+ 1\)/);
  assert.doesNotMatch(action, /createHarnessSession|setActiveHarness|setSelectedModel|harnessId|modelId/);
});

test('a review source opens only its captured snapshot in its current worktree', () => {
  assert.match(workspaceCommands, /useOpenReviewFinding/);
  assert.match(workspaceCommands, /useOpenReviewFinding\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?activeThreadIdRef: workspace\.activeThreadIdRef,[\s\S]*?reviewFindingRequestId: conversation\.reviewFindingRequestId,[\s\S]*?setRouteDirect: root\.setRouteDirect,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?\}\)/);
  assert.doesNotMatch(workspaceCommands, /reviewWorkspaceFindingView/);
  assert.match(publicPort, /useOpenReviewFinding.*workspace\/useOpenReviewFinding/);
  assert.doesNotMatch(opening, /shared\/ipc/);
  assert.match(opening, /await reviewWorkspaceFindingView\(request\.batchId, request\.comment\.id\)/);
  assert.match(opening, /requestId !== reviewFindingRequestId\.current \|\| request\.threadId !== activeThreadIdRef\.current/);
  assert.match(opening, /if \(!activeThread \|\| activeThread\.id !== request\.threadId\) return/);
  assert.match(opening, /if \(view\.kind === 'diff'\)[\s\S]*?openDiffTab[\s\S]*?updateDiffTabById/);
  assert.match(opening, /openReviewFindingTab\(current, \{/);
  const handler = opening.slice(opening.indexOf('const openWorkspaceReviewFinding'));
  const openAt = handler.indexOf('setWorkspaceTabs');
  const routeAt = handler.lastIndexOf("setRouteDirect('live')");
  assert.ok(openAt >= 0 && routeAt > openAt, 'the snapshot tab must be stored before its live route is selected');
});
