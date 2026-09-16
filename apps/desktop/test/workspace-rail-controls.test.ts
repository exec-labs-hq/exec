import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  isWorkspaceRightPanelVisible,
  nextWorkspaceRailVisibility,
  reconcileWorkspaceRailVisibility,
} from '../ui/features/workspace/layout/workspace-rail-selectors.js';

const controlsSource = readFileSync(
  new URL('../ui/features/workspace/layout/useWorkspaceRailControls.ts', import.meta.url),
  'utf8',
);

test('workspace rail controls keep split rails exclusive and requests ordered', () => {
  const bothOpen = { sidebarOpen: true, filesPanelOpen: true };
  assert.deepEqual(
    nextWorkspaceRailVisibility(bothOpen, 'left', true, true),
    { sidebarOpen: true, filesPanelOpen: false },
  );
  assert.deepEqual(
    nextWorkspaceRailVisibility(bothOpen, 'right', true, true),
    { sidebarOpen: false, filesPanelOpen: true },
  );
  assert.deepEqual(
    nextWorkspaceRailVisibility(bothOpen, 'left', false, true),
    { sidebarOpen: false, filesPanelOpen: true },
    'closing a rail must not redirect the other rail',
  );
  assert.deepEqual(
    reconcileWorkspaceRailVisibility(bothOpen, true),
    { sidebarOpen: true, filesPanelOpen: false },
  );
  assert.equal(isWorkspaceRightPanelVisible(bothOpen, true, true), true);
  assert.equal(isWorkspaceRightPanelVisible(bothOpen, false, true), false);

  const gitAt = controlsSource.indexOf("showSidePanel('right', true)");
  const gitRequestAt = controlsSource.indexOf('setGitChangesRequest((request) => request + 1)');
  const reviewAt = controlsSource.lastIndexOf("showSidePanel('right', true)");
  const reviewRequestAt = controlsSource.indexOf('setReviewRequest((request) => request + 1)');
  assert.ok(gitAt >= 0 && gitAt < gitRequestAt);
  assert.ok(reviewAt >= 0 && reviewAt < reviewRequestAt);
  assert.doesNotMatch(controlsSource, /console\/|shared\/ipc/);
});
