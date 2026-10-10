import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  latestCompletedTurnId,
  summarizeWorkspaceChanges,
} from '../../model/completion-summary.js';
import { TaskCompletionSummary } from '../TaskCompletionSummary.js';
import type { ChangeEntry } from '../../../../../entities/workspace/model/files.js';

const changes: ChangeEntry[] = [
  { path: 'z-last.ts', status: 'M', additions: 3, deletions: 1 },
  { path: 'src/new-file.ts', status: 'A', additions: 4, deletions: 0 },
  { path: 'old-file.ts', status: 'D', additions: 0, deletions: 5 },
  { path: 'untracked.ts', status: 'U', additions: 2, deletions: 0 },
  { path: 'src/renamed.ts', previousPath: 'src/old-name.ts', status: 'R', additions: 7, deletions: 2 },
];

test('completion summary gives exact totals, plain-language buckets, and a stable top-three preview', () => {
  const before = changes.map((change) => ({ ...change }));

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
