import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const loading = read('components/LoadingIndicator.tsx');
const workspaceRailDestinations = read('features/workspace/rail/WorkspaceRailDestinations.tsx');
const workspaceChangesList = read('features/workspace/changes/components/WorkspaceChangesFileList.tsx');
const workspaceFileTree = read('features/workspace/files/components/WorkspaceFileTree.tsx');
const workspaceFileSearchResults = read('features/workspace/files/components/WorkspaceFileSearchResults.tsx');

test('one presentational loading primitive delegates status and labels to Astryx Spinner', () => {
  assert.match(loading, /@astryxdesign\/core\/Spinner/);
  assert.match(loading, /<Spinner[\s\S]*aria-label=\{label\}/);
  assert.match(loading, /aria-hidden="true"/);
  assert.doesNotMatch(loading, /Promise|setTimeout|useState|useEffect/);
});
test('ordinary waits use the shared loading indicator while richer loading surfaces remain specialized', () => {
  for (const path of [
    'features/workspace/changes/components/WorkspaceChangesFileList.tsx',
    'features/workspace/files/components/WorkspaceFileTree.tsx',
    'features/workspace/files/components/WorkspaceFileSearchResults.tsx',
    'features/workspace/right-panel/agent-sessions/AgentSessionsList.tsx',
    'features/conversations/composer/components/PromptDestinationConversationChoices.tsx',
    'features/conversations/composer/components/ComposerInput.tsx',
    'features/conversations/composer/components/HarnessModelPicker.tsx',
    'features/conversations/transcript/components/TranscriptViewport.tsx',
    'features/workspace/documents/code/CodeEditor.tsx',
    'features/workspace/diffs/components/DiffView.tsx',
    'features/workspace/documents/output/OutputView.tsx',
    'features/workspace/documents/large-file/LargeFileView.tsx',
    'features/reviews/workspace/WorkspaceReviewFindingCard.tsx',
    'features/settings/primitives/components/SettingsButton.tsx',
    'features/goals/editor/composer/components/PlanComposerSelectorRow.tsx',
    'features/goals/editor/components/PlanHeader.tsx',
    'features/goals/editor/review/components/PlanReviewSetup.tsx',
    'features/reviews/components/ReviewProgress.tsx',
    'organization/OrganizationGate.tsx',
    'auth/main.tsx',
  ]) {
    assert.match(read(path), /LoadingIndicator/, `${path} must use the shared loading contract`);
  }

  assert.match(read('features/goals/board/PlanBoard.tsx'), /PlanBoardSkeleton/);
  assert.match(read('features/goals/list/PlanList.tsx'), /PlanListSkeleton/);

  assert.match(read('features/settings/general/GeneralSettingsPage.tsx'), /SettingsRowSkeleton/);
  assert.match(read('features/settings/agents/components/ManagedAgentSettingsList.tsx'), /SettingsRowSkeleton/);
  assert.match(read('features/settings/components/PrivacyDataSettingsPage.tsx'), /SettingsRowSkeleton/);

  assert.match(read('features/goals/screens/PlanSkeleton.tsx'), /Loading plan/);
  assert.match(read('features/conversations/transcript/components/ThreadLoadingIndicator.tsx'), /ThreadLoadingIndicator/);
});

test('the Changes review badge names its count on hover and never uses a custom rotating icon', () => {
  assert.match(workspaceRailDestinations, /workspaceReviewCommentCountLabel/);
  assert.match(workspaceRailDestinations, /<Tooltip content=\{badge > 0 \? workspaceReviewCommentCountLabel\(badge\) : label\} hasHoverIndication=\{false\}>/);
  assert.doesNotMatch(workspaceRailDestinations, /animate-spin/);
});

test('review finding opening and sidebar waits never fall back to text-only loading states', () => {
  assert.match(read('features/reviews/workspace/WorkspaceReviewFindingCard.tsx'), /<LoadingIndicator size="sm" label="Opening finding" visuallyHidden \/>/);
  assert.match(workspaceChangesList, /<LoadingIndicator label="Loading changes"/);
  assert.match(workspaceFileTree, /<LoadingIndicator label="Loading files"/);
  assert.match(workspaceFileSearchResults, /<LoadingIndicator label="Searching files"/);
  assert.doesNotMatch(workspaceChangesList, />Loading changes…</);
  assert.doesNotMatch(read('features/workspace/right-panel/agent-sessions/AgentSessionsList.tsx'), />Loading sessions…</);
});

test('usage surfaces use Astryx Skeleton to avoid showing "unavailable" during load', () => {
  const usageOverviewSkeleton = read('features/usage/components/UsageOverviewHeroSkeleton.tsx');
  const usageDailySkeleton = read('features/usage/components/UsageDailyChartSkeleton.tsx');
  const usageHarnessSkeleton = read('features/usage/components/UsageHarnessList.tsx');
  const usageProjectSkeleton = read('features/usage/components/UsageProjectList.tsx');
  const usageMetricTiles = read('features/usage/components/UsageMetricTiles.tsx');
  const usageModal = read('features/usage/components/UsageModal.tsx');
  const usageModalOverview = read('features/usage/components/UsageModalOverview.tsx');
  const usageModalHost = read('features/usage/components/UsageModalHost.tsx');
  const usageSettingsPage = read('features/settings/components/UsageSettingsPage.tsx');
  const usageSettingsOverview = read('features/settings/components/UsageSettingsOverview.tsx');

  for (const source of [
    usageOverviewSkeleton,
    usageDailySkeleton,
    usageHarnessSkeleton,
    usageProjectSkeleton,
    usageMetricTiles,
  ]) {
    assert.match(source, /from '@astryxdesign\/core\/Skeleton'/);
  }
  assert.match(usageDailySkeleton, /UsageDailyChartSkeleton/);
  assert.match(usageHarnessSkeleton, /UsageHarnessListSkeleton/);
  assert.match(usageProjectSkeleton, /UsageProjectListSkeleton/);
  assert.match(usageMetricTiles, /UsageMetricTilesSkeleton/);

  assert.match(usageModalOverview, /UsageOverviewHeroSkeleton/);
  assert.match(usageModal, /loading\?: boolean/);
  assert.match(usageSettingsOverview, /from '@astryxdesign\/core\/Skeleton'/);
  assert.match(usageSettingsPage, /loading\?: boolean/);

  assert.match(usageModalHost, /loading=\{awaitingCurrentPeriod \|\| loading\}/);
});

test('conversation transcript initial loading uses geometry-accurate ThreadTranscriptSkeleton instead of a spinner', () => {
  const threadView = read('features/conversations/transcript/components/HarnessThreadView.tsx');
  const viewport = read('features/conversations/transcript/components/TranscriptViewport.tsx');
  const skeletonPrimitives = read('components/skeletons/primitives/transcript.tsx');

  assert.match(threadView, /import \{ TranscriptViewport \} from '\.\/TranscriptViewport\.js'/);
  assert.match(viewport, /import \{ ThreadTranscriptSkeleton \} from '\.\.\/\.\.\/\.\.\/\.\.\/components\/skeletons\/index\.js'/);
  assert.match(viewport, /initialLoading \? \(\s*<ThreadTranscriptSkeleton \/>\s*\) :/);
  assert.doesNotMatch(viewport, /initialLoading \? \(\s*<div[^>]*>\s*<LoadingIndicator/);

  // Background session warming must be a screen-reader announcement without visual layout jump
  assert.match(viewport, /resumeState === 'resuming' && \(\s*<span className="sr-only" role="status">/);

  // Skeleton structure must match real transcript layout geometry
  assert.match(skeletonPrimitives, /export function ThreadTranscriptSkeleton/);
  assert.match(skeletonPrimitives, /rounded-card border border-border bg-card\/60/);
  assert.match(skeletonPrimitives, /max-w-\[680px\]/);
});

test('skeleton primitives preserve their public contract in the components layer', () => {
  const publicPort = read('components/skeletons/primitives/public.ts');
  const atoms = read('components/skeletons/primitives/atoms.tsx');
  const surfaces = [
    read('components/skeletons/primitives/plans.tsx'),
    read('components/skeletons/primitives/loops.tsx'),
    read('components/skeletons/primitives/agent-sessions.tsx'),
    read('components/skeletons/primitives/transcript.tsx'),
    read('components/skeletons/primitives/picker.tsx'),
    read('components/skeletons/primitives/settings.tsx'),
    read('components/skeletons/primitives/lists.tsx'),
  ];

  for (const name of [
    'SkeletonLine', 'SkeletonCircle', 'SkeletonParagraph', 'PlanBoardSkeleton',
    'PlanListSkeleton', 'PlanChecklistSkeleton', 'LoopsGridSkeleton', 'AgentSessionsSkeleton',
    'ThreadTranscriptSkeleton', 'PickerMenuSkeleton', 'SettingsGroupSkeleton',
    'SettingsRowSkeleton', 'MemoryListSkeleton', 'NotificationListSkeleton',
  ]) {
    assert.match(publicPort, new RegExp(name), `public skeleton port must retain ${name}`);
  }
  assert.match(atoms, /<Skeleton width="100%" height=\{height\} radius=\{radius\} index=\{index\}/);
  assert.match(atoms, /index=\{indexOffset \+ i\}/);
  for (const source of surfaces) {
    assert.match(source, /role="status"/);
    assert.match(source, /aria-hidden="true"/);
    assert.doesNotMatch(source, /useState|useEffect|shared\/ipc|console\//);
  }
  assert.match(surfaces[5]!, /count = 2/);
  assert.match(surfaces[5]!, /hasAvatar = false/);
  assert.match(surfaces[6]!, /dense \? 'py-2' : 'py-2.5'/);
});
