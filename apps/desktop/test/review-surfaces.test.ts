/**
 * What the two review surfaces promise, proven where it is decidable.
 *
 * The reviewer-selection rules, the secret-shaped path check, and the composer
 * draft are pure functions, so they are tested by calling them. The rendering
 * rules that matter for safety - plain text only, no auto-linking, no executable
 * scheme - are structural, because a component that never interprets Markdown
 * cannot be shown to interpret it by rendering one example.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  MAX_REVIEWERS,
  canSubmit,
  duplicateIndices,
  reconcileChoices,
  reviewerCountSentence,
  sameReviewer,
  suggestNextChoice,
  type ReviewerChoice,
} from '../ui/features/reviews/model/reviewer-selection.js';
import { formatDuration, relativeTime, shortTreeId } from '../ui/features/reviews/runtime/useReviewDisplayClock.js';
import { severityLabel, severitySummary, SEVERITY_ORDER } from '../ui/features/reviews/components/ReviewProgress.js';
import type { HarnessInventoryItem, HarnessModel } from '../../../packages/core/src/harness-host/protocol.js';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const rail = read('features/reviews/workspace/WorkspaceReviewRail.tsx');
const railContent = read('features/reviews/workspace/WorkspaceReviewRailContent.tsx');
const findingCard = read('features/reviews/workspace/WorkspaceReviewFindingCard.tsx');
const picker = read('features/reviews/components/ReviewerPicker.tsx');
const progress = read('features/reviews/components/ReviewProgress.tsx');
const preferences = read('features/reviews/workspace/useWorkspaceReviewPreferences.ts');
const hook = read('features/reviews/workspace/useWorkspaceReview.ts');
const reviewApi = read('features/reviews/api.ts');
const diffView = [
  read('features/workspace/diffs/components/DiffView.tsx'),
  read('features/workspace/diffs/components/DiffEditorSurface.tsx'),
  read('features/workspace/diffs/hooks/useReviewFindingViewZone.tsx'),
].join('\n');
const findingDetail = read('features/reviews/components/ReviewFindingAnnotation.tsx');
const workspaceTabContentAdapter = read('features/workspace/components/WorkspaceTabContentAdapter.tsx');
const findingContent = read('features/reviews/components/ReviewFindingContent.tsx');
const findingView = read('features/reviews/components/ReviewFindingView.tsx');
const reviewBody = read('features/reviews/components/ReviewBody.tsx');
const reviewCodeBlock = read('features/reviews/components/ReviewCodeBlock.tsx');
const reviewPublicPort = read('features/reviews/public.ts');
const workspaceChanges = read('features/workspace/right-panel/WorkspaceRightPanelChanges.tsx');

function agent(harnessId: string, models: string[]): HarnessInventoryItem {
  return {
    harnessId,
    displayName: harnessId,
    models: models.map((id) => ({ id, displayName: id })) as HarnessModel[],
  } as HarnessInventoryItem;
}

test('the saved-worktree rail is final, fenced, and reached through its public port', () => {
  assert.match(reviewPublicPort, /WorkspaceReviewRail.*workspace\/WorkspaceReviewRail/);
  assert.match(rail, /Open a task worktree to review saved changes\./);
  assert.match(railContent, /displayed\.id !== review\.current\?\.id/);
  assert.match(railContent, /onSendToComposer\(shown\)/);
  assert.match(workspaceChanges, /onOpenReviewPath=\{\(\) => onRequestReview\(\)\}/);
  assert.match(workspaceChanges, /<WorkspaceChangesActionBar onReview=\{onRequestReview\} \/>/);
  assert.doesNotMatch(workspaceChanges, /console\//);
  assert.match(reviewPublicPort, /ReviewFindingAnnotation.*components\/ReviewFindingAnnotation/);
  assert.match(reviewPublicPort, /ReviewFindingView.*components\/ReviewFindingView/);
  for (const source of [rail, railContent, findingCard, findingContent, reviewBody, reviewCodeBlock, picker]) {
    assert.doesNotMatch(source, /console\//);
    assert.doesNotMatch(source, /shared\/ipc/);
  }
});

// --- selection rules ---------------------------------------------------------

test('the same agent on two models is two opinions; the same pair twice is one', () => {
  const codexFast: ReviewerChoice = { harnessId: 'codex', modelId: 'fast' };
  const codexDeep: ReviewerChoice = { harnessId: 'codex', modelId: 'deep' };

  assert.equal(sameReviewer(codexFast, { ...codexFast }), true);
  assert.equal(sameReviewer(codexFast, codexDeep), false);
  assert.deepEqual([...duplicateIndices([codexFast, codexDeep])], []);
  // Only the later row is marked, so the person is told which one to change.
  assert.deepEqual([...duplicateIndices([codexFast, codexDeep, codexFast])], [2]);
  assert.equal(canSubmit([codexFast, codexDeep]), true);
  assert.equal(canSubmit([codexFast, codexFast]), false);
});

test('a submission is one to three complete reviewers and nothing else', () => {
  const one: ReviewerChoice = { harnessId: 'codex', modelId: 'gpt-5' };
  assert.equal(canSubmit([]), false, 'a review with no reviewer is not a review');
  assert.equal(canSubmit([{ harnessId: 'codex', modelId: '' }]), false, 'a half-chosen row cannot start');
  assert.equal(canSubmit([one]), true);
  assert.equal(
    canSubmit(Array.from({ length: MAX_REVIEWERS + 1 }, (_, index) => ({
      harnessId: `agent-${index}`, modelId: 'm',
    }))),
    false,
  );
});

test('a remembered reviewer that no longer exists is dropped, not offered', () => {
  const available = [agent('codex', ['gpt-5']), agent('claude', ['opus'])];
  const models = (harnessId: string): HarnessModel[] | undefined =>
    available.find((item) => item.harnessId === harnessId)?.models;

  const restored = reconcileChoices(
    [
      { harnessId: 'retired-agent', modelId: 'x' },
      { harnessId: 'codex', modelId: 'gpt-5' },
      { harnessId: 'claude', modelId: 'retired-model' },
    ],
    available,
    models,
  );
  assert.deepEqual(restored, [{ harnessId: 'codex', modelId: 'gpt-5' }]);

  // Nothing survived: an empty picker looks broken, so one ready default fills
  // the first row.
  const fallback = reconcileChoices([{ harnessId: 'gone', modelId: 'x' }], available, models);
  assert.deepEqual(fallback, [{ harnessId: 'codex', modelId: 'gpt-5' }]);
  assert.deepEqual(reconcileChoices([], [], models), [], 'with no agents there is nothing to offer');

  // An unloaded catalog is not proof that a model is gone. Discarding here
  // would silently forget a valid choice while the request was in flight.
  const pending = reconcileChoices(
    [{ harnessId: 'codex', modelId: 'gpt-5' }],
    available,
    () => undefined,
  );
  assert.deepEqual(pending, [{ harnessId: 'codex', modelId: 'gpt-5' }]);
});

test('adding a reviewer suggests a distinct agent rather than an instant duplicate', () => {
  const available = [agent('codex', ['gpt-5']), agent('claude', ['opus'])];
  const models = (harnessId: string): HarnessModel[] | undefined =>
    available.find((item) => item.harnessId === harnessId)?.models;

  assert.deepEqual(
    suggestNextChoice([{ harnessId: 'codex', modelId: 'gpt-5' }], available, models),
    { harnessId: 'claude', modelId: 'opus' },
  );
  // Every agent is already chosen: an empty row is honest, a duplicate is not.
  assert.deepEqual(
    suggestNextChoice(
      [{ harnessId: 'codex', modelId: 'gpt-5' }, { harnessId: 'claude', modelId: 'opus' }],
      available,
      models,
    ),
    { harnessId: '', modelId: '' },
  );
});

test('the usage multiplier is stated before submission, in plain words', () => {
  assert.match(reviewerCountSentence(1), /1 reviewer/);
  assert.match(reviewerCountSentence(3), /3 independent reviewers/);
  for (const count of [1, 2, 3]) {
    assert.match(reviewerCountSentence(count), /provider/, 'a person should know what this costs');
  }
});

// --- secret-shaped paths -----------------------------------------------------

test('the path warning is native\u2019s answer, not the renderer\u2019s opinion', () => {
  // The matching rules are proven in Rust, where the gate lives. What matters
  // here is that this surface never decides: it previews native's answer and
  // submits again after the person confirms, and admission refuses until then.
  assert.match(hook, /reviewSecretShapedPaths/);
  assert.doesNotMatch(
    rail,
    /\.env|\.pem|id_rsa/,
    'a second copy of the pattern list here would drift from the one that enforces it',
  );
  assert.match(rail, /review\.secretShapedPaths/);
  assert.match(rail, /secretsAcknowledged: true/);
  assert.match(hook, /secretsAcknowledged: options\?\.secretsAcknowledged \?\? false/);
});

test('provider consent is a durable native fact before any capture', () => {
  assert.match(preferences, /reviewGrantProviderConsent/);
  assert.match(preferences, /reviewConsentedProviders/);
  assert.doesNotMatch(
    preferences,
    /localStorage\.setItem\(\s*consentKey/,
    'an approval a caller merely remembers is not an approval',
  );
  // Recorded before the review continues, so a stored refusal cannot follow a
  // person's approval.
  assert.match(rail, /grantConsent\(consentFor\)/);
});

// --- time and severity -------------------------------------------------------

test('durations are coarse, so a person is not invited to watch a number', () => {
  assert.equal(formatDuration(0), 'just now');
  assert.equal(formatDuration(45_000), 'just now', 'never seconds');
  assert.equal(formatDuration(2 * 60_000), '2 min');
  assert.equal(formatDuration(60 * 60_000), '1 hr');
  assert.equal(formatDuration(65 * 60_000), '1 hr 5 min');
  assert.equal(formatDuration(-1), 'just now', 'a clock that ran backwards is not negative time');

  const now = Date.UTC(2026, 7, 31, 12, 0, 0);
  assert.equal(relativeTime(now / 1000 - 360, now), '6 min ago');
  assert.equal(relativeTime(null, now), null);
  assert.equal(shortTreeId('7ac90f1abcdef'), '7ac90f1');
});

test('severity reads high first and is written the way a person says it', () => {
  assert.deepEqual(
    ['low', 'med', 'high'].sort((left, right) => SEVERITY_ORDER[left]! - SEVERITY_ORDER[right]!),
    ['high', 'med', 'low'],
  );
  assert.equal(severityLabel('med'), 'Medium', 'the stored enum is not the word a person reads');
  assert.equal(severitySummary({ high: 2, med: 5, low: 8 }), '2 high · 5 medium · 8 low');
  assert.equal(severitySummary({ high: 1 }), '1 high', 'empty buckets are omitted, not shown as zero');
  assert.equal(severitySummary({}), '');
});

// --- rendering and safety contracts -----------------------------------------

/** Comments describe intent; only executable code can violate a safety rule. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

test('review comments render as text, never as something that can act', () => {
  // A comment is written by a model that read repository content which may try
  // to instruct it. Interpreting that output is the one thing this surface
  // must never do.
  const code = withoutComments(railContent);
  for (const forbidden of [
    'dangerouslySetInnerHTML',
    'Markdown',
    'innerHTML',
    'href=',
    'window.open',
    'openExternal',
    'createElement(',
  ]) {
    assert.ok(
      !code.includes(forbidden),
      `the workspace review pane must not use ${forbidden}`,
    );
  }
  // Each raw report remains text on the one detailed card.
  const content = withoutComments(findingContent);
  for (const forbidden of ['dangerouslySetInnerHTML', 'innerHTML', 'Markdown']) {
    assert.ok(!content.includes(forbidden), `the finding content must not use ${forbidden}`);
  }
  assert.match(content, /\{report\.title\}/);
  assert.match(content, /<ReviewBody body=\{report\.body\} \/>/);
});

test('corroborating reports occupy one detailed card, with every source visible', () => {
  const content = withoutComments(findingContent);
  assert.match(content, /Found by \{group\.reports\.length\} reviewers/);
  assert.match(content, /group\.reports\.map/);
  assert.match(content, /report\.harnessId/);
  assert.match(content, /report\.modelId/);
  assert.match(content, /border-t border-border pt-3/);
  assert.doesNotMatch(content, /Individual reports|Show individual|View individual/);
  assert.match(railContent, /finding\.reports\.length/);
  assert.match(railContent, /findingsSummary/);
});

test('a workspace finding can show evidence and a suggestion without nesting an editor in its source button', () => {
  assert.match(reviewBody, /<ReviewCodeBlock/);
  assert.match(reviewCodeBlock, /readOnly:\s*true/);
  assert.match(reviewCodeBlock, /domReadOnly:\s*true/);
  assert.match(reviewBody, /label=\{part\.label === 'Evidence' \? 'Evidence' : 'Suggestion'\}/);
  const card = withoutComments(findingCard);
  assert.match(card, /<article/);
  assert.match(card, /<ReviewFindingContent/);
  assert.match(card, /<button/);
  assert.doesNotMatch(card, /<button[\s\S]*?<ReviewFindingContent/);
});

test('one consensus control can collapse readable detail without hiding individual reports behind separate controls', () => {
  const content = withoutComments(findingContent);
  assert.match(content, /useState\(true\)/);
  assert.match(content, /aria-expanded=\{expanded\}/);
  assert.match(content, /Show less/);
  assert.match(content, /Show details/);
  assert.match(content, /group\.representative\.title/);
  assert.match(reviewBody, /type-caption leading-\[1\.55\] text-foreground\/80/);
  assert.doesNotMatch(content, /group\.reports\.map[\s\S]*?<button/);
});

test('state is carried by a glyph and a word, never by colour alone', () => {
  assert.match(progress, /function RunGlyph/);
  assert.match(progress, /function runStatus/);
  // Every reviewer row renders both.
  assert.match(progress, /<RunGlyph state=\{run\.state\} \/>/);
  assert.match(progress, /\{runStatus\(run, now\)\}/);
});

test('the live region announces batch transitions and nothing that ticks', () => {
  const liveRegions = progress.match(/aria-live=/g) ?? [];
  assert.equal(liveRegions.length, 1, 'one region, so announcements cannot pile up');
  assert.match(progress, /aria-live="polite"[\s\S]{0,120}\{summary\}/);
  // The summary is a count of finished reviewers, not a timer or a comment.
  assert.match(progress, /const summary = running[\s\S]{0,160}reviewers finished/);
});

test('a duplicate reviewer is marked on its own row rather than failing silently', () => {
  assert.match(picker, /Choose a different reviewer\./);
  assert.match(picker, /role="alert"/);
  assert.match(picker, /border-danger/);
  // The remove control is absent when there is nothing to remove.
  assert.match(picker, /choices\.length > 1 && \(/);
});

test('remembered choices are convenience state and never carry attribution', () => {
  assert.match(preferences, /exec\.reviewers\.v1/);
  // Bounded identifiers only: nothing here should be able to grow.
  assert.match(preferences, /harnessId\.length <= 128/);
  assert.match(preferences, /modelId\.length <= 256/);
  // Consent is not remembered here at all. It gates admission, so it belongs to
  // the layer that can refuse rather than to the one that asks.
  assert.ok(
    !preferences.includes('localStorage.setItem(consentKey'),
    'an approval kept only in the renderer is advice, not a gate',
  );
});

test('granting consent continues the same request instead of restarting it', () => {
  const code = withoutComments(rail);
  // The approval is recorded durably before the request continues, so the
  // check that follows sees it. That is what lets one press of Review disclose
  // three providers in turn without a refusal in between.
  assert.match(code, /grantConsent\(consentFor\)\.then\(\s*\(\) => startWorkspaceReview\(review\)/);

  // The secret-shaped warning is acknowledged for one submission and never
  // remembered: the risk belongs to a set of changed files, not to a provider.
  assert.match(code, /startWorkspaceReview\(review, \{ secretsAcknowledged: true \}\)/);
  assert.ok(
    !code.includes('grantSecretConsent') && !preferences.includes('secret'),
    'nothing may remember a secret-shaped acknowledgement',
  );
});

test('workspace review keeps its results on this device', () => {
  for (const forbidden of ['fetch(', 'cloud', 'organizationId']) {
    assert.ok(!hook.includes(forbidden), `workspace review must not reach ${forbidden}`);
  }
});

test('a workspace finding opens a review-scoped diff instead of expanding in the sidebar', () => {
  const code = withoutComments(railContent);
  assert.match(code, /onOpenFinding/);
  assert.doesNotMatch(code, /const \[expanded, setExpanded\] = useState\(false\)/);
  assert.match(reviewApi, /review_workspace_finding_view/);
});

test('a workspace finding measures complete wrapped content without horizontal scrolling', () => {
  const sidebar = withoutComments(findingCard);
  const annotation = withoutComments(findingDetail);
  const content = withoutComments(findingContent);
  const source = withoutComments(diffView);

  assert.match(sidebar, /<LoadingIndicator size="sm" label="Opening finding" visuallyHidden \/>/);
  assert.doesNotMatch(sidebar, /opening \? "Opening"/);
  assert.match(source, /changeViewZones/);
  assert.match(source, /const hasFindingFile = finding !== null && content !== null/);
  assert.match(source, /afterLineNumber: model\.getLineCount\(\)/);
  assert.match(source, /revealLineInCenter\(model\.getLineCount\(\)\)/);
  assert.match(source, /const viewZone: MonacoEditor\.IViewZone/);
  assert.match(source, /heightInPx: 1/);
  assert.match(source, /new ResizeObserver\(\(\) => layoutViewZone\(\)\)/);
  assert.match(source, /flushSync\(\(\) => root\.render\(/);
  assert.match(source, /node\.style\.width = `\$\{editor\.getLayoutInfo\(\)\.contentWidth\}px`/);
  assert.match(source, /editor\.onDidLayoutChange\(layoutViewZone\)/);
  assert.match(source, /viewZone\.heightInPx = Math\.ceil\(node\.scrollHeight\)/);
  assert.match(source, /accessor\.layoutZone\(id\)/);
  assert.match(source, /wordWrap: finding \? 'on' : 'off'/);
  assert.match(source, /diffWordWrap: finding \? 'on' : 'off'/);
  assert.match(source, /scrollbar: finding \? \{ horizontal: 'hidden' \} : undefined/);
  assert.doesNotMatch(source, /heightInLines: 4/);
  assert.doesNotMatch(source, /finding && !hasCurrentFinding/);
  // A card, not a tinted strip: its own bordered surface and real padding, at
  // the same compact-control radius the review actions use. The border is the
  // whole separation - an inline annotation has no elevation to cast.
  assert.match(annotation, /rounded-compact-control border border-border bg-card px-3 py-2\.5"/);
  assert.doesNotMatch(annotation, /shadow-/);
  assert.equal(annotation.match(/rounded-compact-control/g)?.length, 2, 'card and action share one radius');
  assert.match(content, /break-words/);
  assert.doesNotMatch(annotation, /overflow-hidden/);
  // Consensus reports have one quiet divider inside their shared card.
  assert.match(content, /border-t border-border pt-3/);
  assert.match(annotation, /flex(?: [^" ]+)* justify-end/);
  // Severity is written by the helpers the sidebar row uses, so one finding
  // cannot be described two ways. The path and lines are the sidebar's job:
  // the card is already pinned to the file the reader has open.
  assert.match(content, /severityTone\(group\.severity\)/);
  assert.match(content, /severityLabel\(group\.severity\)/);
  // Monaco paints a text cursor over its content, so the action says it is one.
  assert.match(annotation, /cursor-pointer/);
  for (const unwanted of ['AI review ·', 'Back to review', 'From ']) {
    assert.ok(!annotation.includes(unwanted), `the inline annotation must not show ${unwanted}`);
  }
  assert.doesNotMatch(source, /onCloseReviewFinding/);
  assert.match(annotation, /Fix with AI/);
  assert.match(annotation, /onFix\(finding\)/);
  assert.match(source, /onFixReviewFinding/);
  assert.match(workspaceTabContentAdapter, /<ReviewFindingAnnotation[\s\S]*?onFix=\{onFix\}/);
  assert.match(findingView, /onFix=\{onFix\}/);
  assert.doesNotMatch(source, /Fix with AI/);
});

test('the annotation inside the editor is a real control, not a picture of one', () => {
  const source = withoutComments(diffView);
  const annotation = withoutComments(findingDetail);
  const consoleCss = readFileSync(
    new URL('../ui/styles/console.css', import.meta.url),
    'utf8',
  );

  // Monaco paints `.view-lines` after `.view-zones`, so an unlifted zone is
  // covered by the text layer and its action never receives a press.
  assert.match(source, /node\.style\.zIndex = '10'/);
  // Monaco's own blue focus outline is not a colour this product owns, and no
  // utility class outranks its `[tabindex="-1"]:focus` rule.
  assert.match(annotation, /exec-review-annotation/);
  assert.match(consoleCss, /\.monaco-editor section\.exec-review-annotation:focus/);
  assert.match(consoleCss, /\.monaco-editor \.exec-review-annotation button:focus/);
  // The action keeps a focus ring, from the product's own ring token.
  assert.match(annotation, /focus-visible:ring-ring/);
});
