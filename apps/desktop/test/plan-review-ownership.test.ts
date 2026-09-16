/**
 * The renderer submits reviews. It does not own them.
 *
 * Review used to be orchestrated by the plan page: it created the session, held
 * the ten-minute timer, and decided when a run had finished. That works only
 * while the page is mounted, so navigating away left an agent running with
 * nobody able to stop it and a service row stuck at `running`.
 *
 * These assertions are structural on purpose. The behaviour they protect - a
 * review that outlives its surface - cannot be observed from a unit test that
 * mounts and unmounts a hook, because the thing that must keep running lives in
 * another process. What can be proven here is that the renderer no longer holds
 * any of the primitives it would need in order to own the lifecycle.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const agent = [
  read('features/plans/editor/hooks/usePlanAgent.ts'),
  read('features/plans/editor/hooks/usePlanAgentProposal.ts'),
  read('features/plans/editor/hooks/usePlanAgentReviewRefresh.ts'),
  read('features/plans/editor/hooks/usePlanAgentCatalog.ts'),
].join('\n');
const planReview = read('features/plans/editor/hooks/usePlanReview.ts');
const submission = read('features/reviews/workspace/useWorkspaceReviewSubmission.ts');
const reviewContracts = read('features/reviews/model/contracts.ts');
const copy = read('features/reviews/model/review-copy.ts');
const provider = read('features/plans/provider/CadenceProvider.tsx');
const reviewGroup = read('features/plans/editor/review/PlanReviewGroup.tsx');
const reviewGroupState = read('features/plans/editor/review/hooks/usePlanReviewGroupState.ts');
const reviewGroupModel = read('features/plans/editor/review/model/review-group.ts');
const reviewFindingRow = read('features/plans/editor/review/components/PlanReviewFindingRow.tsx');
const reviewSetup = read('features/plans/editor/review/components/PlanReviewSetup.tsx');

test('the plan surface owns no review session, timer, or terminal decision', () => {
  for (const [name, source] of [['usePlanAgent', agent], ['usePlanReview', planReview]] as const) {
    assert.doesNotMatch(
      source,
      /execPrepareAIReview|execIngestAIReview|planStartAIReview/,
      `${name}: preparing, starting, and settling a review are native responsibilities`,
    );
    assert.doesNotMatch(
      source,
      /setTimeout|AGENT_TURN_TIMEOUT_MS/,
      `${name}: the ten-minute review deadline is the coordinator\u2019s and exists once`,
    );
    // The prompt is the tell. A renderer that composes review instructions is a
    // renderer that believes it is running the review.
    assert.doesNotMatch(
      source,
      /schemaVersion|planDigest|verdict/,
      `${name}: the review prompt and its output contract belong to native`,
    );
  }
  // A proposal is a plan-agent turn the person explicitly asked for, in the
  // plan's own scope, so `usePlanAgent` may still open one. Review may not.
  assert.doesNotMatch(
    planReview,
    /createPlanHarnessSession|sendPlanHarnessText|runAgentTurn/,
    'a review session is opened by the coordinator, never by a page',
  );
  assert.match(planReview, /reviewStartPlanBatch/, 'submission goes through the coordinator');
  assert.match(submission, /reviewStopBatch/, 'Stop is a request to the owner, not a local unmount');
});

test('the final plan agent owns bounded runtime behavior', () => {
  assert.match(agent, /usePlanAgentCatalog/);
  assert.match(agent, /usePlanAgentProposal/);
  assert.match(agent, /usePlanAgentReviewRefresh/);
});

test('the review rail keeps immutable findings and admission controls in bounded final owners', () => {
  assert.ok(reviewGroup.split('\n').length < 200);
  assert.ok(reviewGroupState.split('\n').length < 200);
  assert.ok(reviewGroupModel.split('\n').length < 200);
  assert.ok(reviewFindingRow.split('\n').length < 200);
  assert.ok(reviewSetup.split('\n').length < 200);
  assert.match(reviewGroupState, /groupReviewBatches/);
  assert.match(reviewGroupState, /useDisplayClock/);
  assert.match(reviewFindingRow, /aria-expanded=\{expanded\}/);
  assert.match(reviewFindingRow, /<ReviewBody body=\{comment\.body\} \/>/);
  assert.match(reviewSetup, /inert=\{review\.isReviewing\}/);
  assert.match(reviewSetup, /!review\.isValid \|\| !hasBinding \|\| !revision/);
  assert.match(reviewGroup, /Draft plan updates/);
});

test('the plan composer and the plan reviewers are separate decisions', () => {
  // One selection for both meant choosing a reviewer silently changed the agent
  // a person was drafting with, and vice versa.
  assert.doesNotMatch(
    planReview,
    /selectedAgent|selectedModel/,
    'review must not read the composer\u2019s agent selection',
  );
  assert.doesNotMatch(
    agent,
    /useReviewPreferences|ReviewerChoice/,
    'the composer must not read the remembered reviewer set',
  );
  assert.match(planReview, /useWorkspaceReviewPreferences/);
});

test('the plan surface reconciles nothing it cannot prove is dead', () => {
  assert.doesNotMatch(
    agent,
    /reconciledRunsRef|state === "running"/,
    'settling an interrupted run from whichever page happened to be open is exactly the bug',
  );
  assert.match(
    provider,
    /reviewReconcile\(\)/,
    'recovery runs once for the account, not from a plan page',
  );
});

test('the coordinator reports state through identifiers, never review content', () => {
  const changed = reviewContracts.slice(reviewContracts.indexOf('export interface ReviewChanged'));
  const declaration = changed.slice(0, changed.indexOf('}'));
  for (const field of ['scope', 'scopeId', 'batchId', 'runId', 'phase']) {
    assert.match(declaration, new RegExp(`\\b${field}\\b`));
  }
  for (const forbidden of ['body', 'comments', 'title', 'output', 'path']) {
    assert.doesNotMatch(
      declaration,
      new RegExp(`\\b${forbidden}\\b`, 'i'),
      `a lifecycle event must not become a second copy of review output (${forbidden})`,
    );
  }
});

test('an admission is observed with a bounded poll, not an open-ended wait', () => {
  assert.match(submission, /POLL_ATTEMPTS/);
  assert.match(submission, /attempts > POLL_ATTEMPTS/, 'the poll gives up');
  assert.match(submission, /window\.clearInterval/, 'and is torn down with the surface');
});

test('every refusal a person can see comes from the closed reason vocabulary', async () => {
  const { reviewReasonCopy, REVIEW_REASON_COPY } = await import(
    '../ui/features/reviews/model/review-copy.js'
  );

  // The coordinator's Rust enum and this map must agree. A code the renderer
  // does not know would otherwise render as a raw identifier.
  // Review is served by execd now; the reason vocabulary lives entirely in the
  // portable review types, which are the single source of truth.
  const coordinator = [
    '../src-tauri/crates/exec-domain/src/review/types.rs',
    '../src-tauri/crates/exec-domain/src/review/capture/capture_types.rs',
  ]
    .map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'))
    .join('\n');
  const emitted = [...coordinator.matchAll(/"(review_[a-z_]+)"/g)].map((match) => match[1]!);
  assert.ok(emitted.length >= 9, 'the coordinator declares its reason codes as string literals');
  for (const code of new Set(emitted)) {
    assert.ok(
      Object.hasOwn(REVIEW_REASON_COPY, code),
      `${code} is settled by native but has no sentence`,
    );
  }

  // An unknown code is drift between two layers, not something a person can
  // act on, so it must never surface as the identifier itself.
  for (const unknown of ['', null, undefined, 'review_from_the_future', 'boom']) {
    const sentence = reviewReasonCopy(unknown as string | null | undefined);
    assert.match(sentence, /^[A-Z]/);
    assert.doesNotMatch(sentence, /review_|_/);
  }
  assert.equal(reviewReasonCopy('review_stopped'), 'Stopped');
  assert.doesNotMatch(
    copy,
    /sidecar|handshake|transport|rejected|bridge|local service/i,
    'failure copy never exposes internal terminology',
  );
});
