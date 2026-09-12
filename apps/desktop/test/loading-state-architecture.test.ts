import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const loading = read('shared/LoadingIndicator.tsx');
const rightPanel = read('console/RightPanel.tsx');

test('one presentational loading primitive delegates status and labels to Astryx Spinner', () => {
  assert.match(loading, /@astryxdesign\/core\/Spinner/);
  assert.match(loading, /<Spinner[\s\S]*aria-label=\{label\}/);
  assert.match(loading, /aria-hidden="true"/);
  assert.doesNotMatch(loading, /Promise|setTimeout|useState|useEffect/);
});
test('ordinary waits use the shared loading indicator while richer loading surfaces remain specialized', () => {
  for (const path of [
    'console/RightPanel.tsx',
    'console/agent-sessions/AgentSessionsPane.tsx',
    'console/PromptDestinationPicker.tsx',
    'console/AgentSettingsPage.tsx',
    'console/HarnessComposer.tsx',
    'console/HarnessModelPicker.tsx',
    'console/HarnessThreadView.tsx',
    'console/editor/CodeEditor.tsx',
    'console/editor/DiffView.tsx',
    'console/editor/OutputView.tsx',
    'console/editor/LargeFileView.tsx',
    'console/review/WorkspaceReviewPane.tsx',
    'console/PrivacyDataSettingsPage.tsx',
    'console/settings/SettingsPrimitives.tsx',
    'console/settings/WorkspaceSettingsPage.tsx',
    'console/cadence/PlanListBody.tsx',
    'console/cadence/PlanBoardBody.tsx',
    'console/cadence/plan/PlanComposer.tsx',
    'console/cadence/plan/PlanHeader.tsx',
    'console/cadence/plan/PlanReviewGroup.tsx',
    'console/review/ReviewProgress.tsx',
    'organization/OrganizationGate.tsx',
    'auth/main.tsx',
  ]) {
    assert.match(read(path), /LoadingIndicator/, `${path} must use the shared loading contract`);
  }

  assert.match(read('console/cadence/plan/PlanSkeleton.tsx'), /Loading plan/);
  assert.match(read('console/turnlog/ThreadPrimitives.tsx'), /ThreadLoadingIndicator/);
});

test('the Changes review badge names its count on hover and never uses a custom rotating icon', () => {
  assert.match(rightPanel, /function reviewCommentCountLabel/);
  assert.match(rightPanel, /<Tooltip content=\{badge > 0 \? reviewCommentCountLabel\(badge\) : label\} hasHoverIndication=\{false\}>/);
  assert.doesNotMatch(rightPanel, /animate-spin/);
});

test('review finding opening and sidebar waits never fall back to text-only loading states', () => {
  assert.match(read('console/review/WorkspaceReviewPane.tsx'), /<LoadingIndicator size="sm" label="Opening finding" visuallyHidden \/>/);
  assert.match(read('console/RightPanel.tsx'), /<LoadingIndicator label="Loading changes"/);
  assert.match(read('console/RightPanel.tsx'), /<LoadingIndicator label="Loading files"/);
  assert.match(read('console/RightPanel.tsx'), /<LoadingIndicator label="Searching files"/);
  assert.doesNotMatch(read('console/RightPanel.tsx'), />Loading changes…</);
  assert.doesNotMatch(read('console/agent-sessions/AgentSessionsPane.tsx'), />Loading sessions…</);
});

test('usage surfaces use Astryx Skeleton to avoid showing "unavailable" during load', () => {
  const usagePrimitives = read('console/usage/UsagePrimitives.tsx');
  const usageModal = read('console/usage/UsageModal.tsx');
  const usageSettingsPage = read('console/settings/UsageSettingsPage.tsx');
  const main = read('console/main.tsx');

  assert.match(usagePrimitives, /from '@astryxdesign\/core\/Skeleton'/);
  assert.match(usagePrimitives, /UsageOverviewHeroSkeleton/);
  assert.match(usagePrimitives, /UsageDailyChartSkeleton/);
  assert.match(usagePrimitives, /UsageHarnessListSkeleton/);
  assert.match(usagePrimitives, /UsageProjectListSkeleton/);
  assert.match(usagePrimitives, /UsageMetricTilesSkeleton/);

  assert.match(usageModal, /UsageOverviewHeroSkeleton/);
  assert.match(usageModal, /loading\?: boolean/);
  assert.match(usageSettingsPage, /from '@astryxdesign\/core\/Skeleton'/);
  assert.match(usageSettingsPage, /loading\?: boolean/);

  assert.match(main, /loading: usageAwaitingCurrentPeriod \|\| usageLoading/);
});

test('conversation transcript initial loading uses geometry-accurate ThreadTranscriptSkeleton instead of a spinner', () => {
  const threadView = read('console/HarnessThreadView.tsx');
  const skeletonPrimitives = read('shared/skeletons/SkeletonPrimitives.tsx');

  assert.match(threadView, /import \{ ThreadTranscriptSkeleton \} from '\.\.\/shared\/skeletons\/index\.js'/);
  assert.match(threadView, /initialLoading \? \(\s*<ThreadTranscriptSkeleton \/>\s*\) :/);
  assert.doesNotMatch(threadView, /initialLoading \? \(\s*<div[^>]*>\s*<LoadingIndicator/);

  // Background session warming must be a screen-reader announcement without visual layout jump
  assert.match(threadView, /resumeState === 'resuming' && \(\s*<span className="sr-only" role="status">/);

  // Skeleton structure must match real transcript layout geometry
  assert.match(skeletonPrimitives, /export function ThreadTranscriptSkeleton/);
  assert.match(skeletonPrimitives, /rounded-card border border-border bg-card\/60/);
  assert.match(skeletonPrimitives, /max-w-\[680px\]/);
});
