import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  latestCompletedTurnId,
  summarizeWorkspaceChanges,
} from '../ui/features/conversations/transcript/model/completion-summary.js';
import { TaskCompletionSummary } from '../ui/features/conversations/transcript/components/TaskCompletionSummary.js';
import type { ChangeEntry } from '../ui/entities/workspace/model/files.js';

const componentSource = readFileSync(
  new URL('../ui/features/conversations/transcript/components/TaskCompletionSummary.tsx', import.meta.url),
  'utf8',
);
const threadViewSource = readFileSync(
  new URL('../ui/features/conversations/transcript/components/HarnessThreadTimeline.tsx', import.meta.url),
  'utf8',
);
const transcriptTurnSource = readFileSync(
  new URL('../ui/features/conversations/transcript/components/TranscriptTurn.tsx', import.meta.url),
  'utf8',
);
const completionHookSource = readFileSync(
  new URL('../ui/features/conversations/transcript/hooks/useCompletionSummary.ts', import.meta.url),
  'utf8',
);
const workspaceRightPanelHostSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/WorkspaceRightPanelHost.tsx', import.meta.url),
  'utf8',
);
const workspaceRightPanelChangesSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/WorkspaceRightPanelChanges.tsx', import.meta.url),
  'utf8',
);
const workspaceRightPanelControllerSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/useWorkspaceRightPanelController.ts', import.meta.url),
  'utf8',
);
const workspaceRailControlsSource = readFileSync(
  new URL('../ui/features/workspace/layout/useWorkspaceRailControls.ts', import.meta.url),
  'utf8',
);
const workspaceRailModelSource = readFileSync(
  new URL('../ui/features/workspace/rail/model.ts', import.meta.url),
  'utf8',
);
const workspaceRailBranchesSource = readFileSync(
  new URL('../ui/features/workspace/rail/WorkspaceRailBranches.tsx', import.meta.url),
  'utf8',
);
const workspaceRailChangesBranchSource = readFileSync(
  new URL('../ui/features/workspace/rail/WorkspaceRailChangesBranch.tsx', import.meta.url),
  'utf8',
);
const workspaceChangesActionBarSource = readFileSync(
  new URL('../ui/features/workspace/changes/components/WorkspaceChangesActionBar.tsx', import.meta.url),
  'utf8',
);
const reviewRailSource = readFileSync(
  new URL('../ui/features/reviews/workspace/WorkspaceReviewRail.tsx', import.meta.url),
  'utf8',
);

const changes: ChangeEntry[] = [
  { path: 'z-last.ts', status: 'M', additions: 3, deletions: 1 },
  { path: 'src/new-file.ts', status: 'A', additions: 4, deletions: 0 },
  { path: 'old-file.ts', status: 'D', additions: 0, deletions: 5 },
  { path: 'untracked.ts', status: 'U', additions: 2, deletions: 0 },
  { path: 'src/renamed.ts', previousPath: 'src/old-name.ts', status: 'R', additions: 7, deletions: 2 },
];

test('completion summary gives exact totals, plain-language buckets, and a stable top-three preview', () => {
  const before = structuredClone(changes);

  const summary = summarizeWorkspaceChanges(changes);

  assert.equal(summary.filesChanged, 5);
  assert.equal(summary.additions, 16);
  assert.equal(summary.removals, 8);
  assert.equal(summary.changedLines, 24);
  assert.equal(summary.updatedFiles, 2, 'modified and renamed files are updates');
  assert.equal(summary.addedFiles, 2, 'added and untracked files are additions');
  assert.equal(summary.removedFiles, 1);
  assert.deepEqual(summary.preview.map((change) => change.path), [
    'src/renamed.ts',
    'old-file.ts',
    'src/new-file.ts',
  ]);
  assert.deepEqual(changes, before, 'summarizing must not reorder or mutate Git entries');
});

test('completion card is compact and keeps its one working navigation action', () => {
  assert.match(componentSource, /Changes in this worktree/);
  assert.match(componentSource, /countLabel\(summary\.filesChanged, 'file'\)/);
  assert.match(componentSource, /countLabel\(summary\.changedLines, 'line'\)/);
  assert.match(componentSource, /View Changes/);
  assert.doesNotMatch(componentSource, /Review with AI|Create a PR/);
  assert.match(componentSource, /rounded-card border border-border bg-card/);
  assert.doesNotMatch(componentSource, /shadow-(?:xl|2xl)/);
  assert.doesNotMatch(componentSource, /(?:bg|text|border)-\[#/);
});

test('Git Changes keeps one sharp, icon-labelled primary action fixed below the scrollable file list', () => {
  assert.doesNotMatch(workspaceRightPanelChangesSource, /@stylexjs\/stylex|stylex\.create/);
  assert.match(workspaceChangesActionBarSource, /<div className="flex shrink-0 flex-col gap-1\.5 border-t border-border bg-sidebar px-3 py-2">/);
  assert.match(workspaceChangesActionBarSource, /<Button\s+label="Create a PR"\s+icon=\{<Icon icon=\{CreatePullRequestGlyph\} size="xsm" color="inherit" \/>\}\s+size="sm"\s+variant="primary"\s+className="w-full rounded-compact-control"\s+\/>/);
  // Review shares that bar, above the pull request it precedes, as the same
  // shape of control rather than a second kind of button.
  assert.match(workspaceChangesActionBarSource, /<Button\s+label=\{reviewLabel\}[\s\S]{0,240}variant="secondary"[\s\S]{0,160}className="w-full rounded-compact-control"/);
  // The action stays outside the scroller, so it is reachable without reaching
  // the bottom of a long change list - in either Changes view.
  assert.match(workspaceRightPanelChangesSource, /<WorkspaceRailChangesBranch[\s\S]*?actions=\{<WorkspaceChangesActionBar/);
  assert.match(workspaceRailChangesBranchSource, /<div className="flex min-h-0 flex-1 flex-col">/);
  assert.match(workspaceRailChangesBranchSource, /\{actions\}/);
  assert.doesNotMatch(workspaceChangesActionBarSource, /Create a PR"[^\n]*onClick/);
});

test('Changes owns both of its views without adding a sixth top-level destination', () => {
  assert.match(workspaceRailModelSource, /export type WorkspaceRailChangesView = 'files' \| 'ai_review'/);
  assert.match(
    workspaceRailModelSource,
    /export type WorkspaceRailTab = 'all' \| 'changes' \| 'sessions' \| 'plan'/,
    'the review view is a submode of Changes, never a tab of its own',
  );
  // Reached from one Review action in the Changes action bar, which is itself
  // rendered only while Changes is open, and pressed while the review is on
  // screen.
  assert.match(workspaceRailBranchesSource, /if \(tab === 'changes'\) return changes;/);
  assert.match(workspaceRightPanelChangesSource, /reviewPressed=\{changesView === 'ai_review'\}/);
  assert.doesNotMatch(workspaceRightPanelChangesSource, /SegmentedControl/, 'the switch is replaced by the Review action');
  // The completion card can also land straight on the review.
  assert.match(workspaceRightPanelControllerSource, /setTab\('changes'\);[\s\S]{0,220}setChangesView\('ai_review'\)/);
  // A completion card asking for the file list must not land on review
  // comments for an earlier version of the work.
  assert.match(workspaceRightPanelControllerSource, /setTab\('changes'\);[\s\S]{0,220}setChangesView\('files'\)/);
});

test('workspace review has one home and never a competing button beside the file list', () => {
  assert.doesNotMatch(workspaceRightPanelChangesSource, /Review with AI/, 'the inert duplicate review entry point is removed');
  // Exactly one Review control exists, and the panel never grows a second one
  // that looks the same and does something else.
  assert.equal(workspaceRightPanelChangesSource.match(/<WorkspaceChangesActionBar\b/g)?.length, 1);
  assert.equal(workspaceChangesActionBarSource.match(/function workspaceReviewActionLabel/g)?.length, 1);
  assert.equal(workspaceRightPanelChangesSource.match(/startWorkspaceReview\(workspaceReview\)/g)?.length, 1);
  assert.doesNotMatch(reviewRailSource, /Review again/, 'running a review belongs to the toolbar control');
});

test('completion card presents totals and only previews the most relevant files', () => {
  const markup = renderToStaticMarkup(createElement(TaskCompletionSummary, {
    summary: summarizeWorkspaceChanges(changes),
  }));

  assert.match(markup, /5 files changed/);
  assert.match(markup, /24 lines changed/);
  assert.match(markup, /\+16 additions/);
  assert.match(markup, /−8 removals/);
  assert.match(markup, /renamed\.ts/);
  assert.match(markup, /old-file\.ts/);
  assert.match(markup, /new-file\.ts/);
  assert.match(markup, /\+ 2 more files/);
  assert.match(markup, /View Changes/);
});

test('completion card uses singular plain language when a task changes one line in one file', () => {
  const markup = renderToStaticMarkup(createElement(TaskCompletionSummary, {
    summary: summarizeWorkspaceChanges([
      { path: 'src/one-line.ts', status: 'M', additions: 1, deletions: 0 },
    ]),
  }));

  assert.match(markup, /1 file changed/);
  assert.match(markup, /1 line changed/);
  assert.match(markup, /\+1 addition/);
  assert.match(markup, /1 file updated/);
});

test('latest persisted completion anchors one current worktree summary and View Changes requests the existing Git Changes tab', () => {
  assert.match(completionHookSource, /latestCompletedTurnId\(turns\)/);
  assert.match(completionHookSource, /getGitStatus\(worktreePath\)/);
  assert.doesNotMatch(completionHookSource, /initialCompletedTurnIds|completionRequestKeys/);
  assert.match(threadViewSource, /import \{ TranscriptTurn \} from '\.\/TranscriptTurn\.js';/);
  assert.match(transcriptTurnSource, /const showsChangeSummary = turn\.id === latestCompletedTurn/);
  assert.match(transcriptTurnSource, /<TaskCompletionSummary summary=\{summaryForTurn\} onViewChanges=\{onViewChanges\} onReviewChanges=\{onReviewChanges\} \/>/);
  // View Changes brings the files panel forward through the one function that
  // owns whether a side panel may open, rather than setting the state directly.
  assert.match(workspaceRailControlsSource, /showSidePanel\('right', true\);[\s\S]*?setGitChangesRequest\(\(request\) => request \+ 1\);/);
  assert.match(workspaceRightPanelHostSource, /export function WorkspaceRightPanelHost/);
  assert.match(workspaceRightPanelControllerSource, /gitChangesRequest/);
  assert.match(workspaceRightPanelControllerSource, /setTab\('changes'\)/);
});

test('latest completed turn remains the durable worktree-summary anchor after a conversation is restored', () => {
  assert.equal(latestCompletedTurnId([
    { id: 'first-completed', ordinal: 1, terminalState: 'completed' },
    { id: 'later-failed', ordinal: 3, terminalState: 'failed' },
    { id: 'latest-completed', ordinal: 2, terminalState: 'completed' },
  ]), 'latest-completed');
  assert.equal(latestCompletedTurnId([
    { id: 'failed', ordinal: 1, terminalState: 'failed' },
    { id: 'running', ordinal: 2, terminalState: null },
  ]), null);
});

test('a restored worktree summary scrolls into view only when the reader is already at the latest message', () => {
  assert.match(
    completionHookSource,
    /summary\.filesChanged > 0 && atLatestRef\.current\) scrollToBottom\('instant'\)/,
  );
});

test('completion card is collapsible and collapsed by default', () => {
  const defaultMarkup = renderToStaticMarkup(createElement(TaskCompletionSummary, {
    summary: summarizeWorkspaceChanges(changes),
  }));

  // By default, the disclosure button is collapsed
  assert.match(defaultMarkup, /aria-expanded="false"/);
  assert.match(defaultMarkup, /aria-controls="workspace-changed-files"/);
  assert.match(defaultMarkup, /grid-template-rows:0fr/);
  assert.match(defaultMarkup, /opacity:0/);
  assert.match(defaultMarkup, /aria-hidden="true"/);
  assert.match(defaultMarkup, /inert=""/);
  assert.match(defaultMarkup, /-rotate-90/);

  // When defaultExpanded is true, it renders expanded
  const expandedMarkup = renderToStaticMarkup(createElement(TaskCompletionSummary, {
    summary: summarizeWorkspaceChanges(changes),
    defaultExpanded: true,
  }));

  assert.match(expandedMarkup, /aria-expanded="true"/);
  assert.match(expandedMarkup, /grid-template-rows:1fr/);
  assert.match(expandedMarkup, /opacity:1/);
  assert.match(expandedMarkup, /aria-hidden="false"/);
  assert.doesNotMatch(expandedMarkup, /inert=""/);
  assert.match(expandedMarkup, /rotate-0/);
});
