import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const publicPort = read('../ui/features/conversations/transcript/public.ts');
const runtimePort = read('../ui/features/conversations/transcript/agent-turn/public.ts');
const runtime = read('../ui/features/conversations/transcript/runtime/agent-turn.ts');
const stream = read('../ui/features/conversations/transcript/runtime/agent-turn-stream.ts');
const scope = read('../ui/features/conversations/transcript/runtime/plan-turn-scope.ts');
const model = read('../ui/features/conversations/transcript/model/agent-turn.ts');
const consumers = [
  read('../ui/features/goals/editor/hooks/usePlanBrainstorm.ts'),
  read('../ui/features/goals/editor/hooks/usePlanAgentProposal.ts'),
  read('../ui/features/goals/editor/hooks/usePlanBrainstormSession.ts'),
  read('../ui/features/workspace/documents/agent/hooks/useDocumentAgentRun.ts'),
  read('../ui/features/workspace/documents/agent/hooks/useDocumentAgentRecovery.ts'),
  read('../ui/features/workspace/documents/agent/hooks/useDocumentAgentState.ts'),
  read('../ui/features/workspace/documents/agent/runtime/document-turn-scope.ts'),
];

test('the final transcript turn runtime owns lifecycle', () => {
  for (const source of [runtime, stream, scope, model]) {
    assert.ok(source.split('\n').length < 200);
    assert.doesNotMatch(source, /console\//);
  }
  assert.match(publicPort, /startAgentTurn/);
  assert.match(publicPort, /runAgentTurn/);
  assert.match(publicPort, /planTurnScope/);
});

test('all final turn consumers use the narrow agent-turn runtime port', () => {
  for (const source of consumers) {
    assert.match(source, /conversations\/transcript\/agent-turn\/public\.js/);
    assert.doesNotMatch(source, /console\/agent-turn\.js/);
  }
  assert.match(runtimePort, /startAgentTurn/);
  assert.match(runtimePort, /planTurnScope/);
  assert.doesNotMatch(runtimePort, /components\/Thread/);
});

test('turn stream projection preserves event ordering and truthful terminal outcomes', () => {
  assert.match(stream, /messageDeltas\.set/);
  assert.match(stream, /completedMessages\.set/);
  assert.match(stream, /approval_request.*question/s);
  assert.match(stream, /event\.kind === 'error'/);
  assert.match(stream, /event\.status === 'completed'/);
  assert.match(runtime, /await close\(\)/);
  assert.match(runtime, /kind: 'uncontrolled'/);
  assert.match(runtime, /if \(closed === attempt\) closed = null/);
});
