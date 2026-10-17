import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  isWorkspaceRightPanelVisible,
  nextWorkspaceRailVisibility,
  reconcileWorkspaceRailVisibility,
} from '../workspace-rail-selectors.js';

test('workspace rail controls keep split rails exclusive', () => {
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
});

test('both rails can stay open without a split', () => {
  const bothOpen = { sidebarOpen: true, filesPanelOpen: true };
  assert.deepEqual(nextWorkspaceRailVisibility(bothOpen, 'left', true, false), bothOpen);
  assert.deepEqual(nextWorkspaceRailVisibility(bothOpen, 'right', true, false), bothOpen);
  assert.equal(reconcileWorkspaceRailVisibility(bothOpen, false), bothOpen);
});

test('closing the split screen automatically opens both the left and right rails', () => {
  const leftOnly = { sidebarOpen: true, filesPanelOpen: false };
  assert.deepEqual(
    reconcileWorkspaceRailVisibility(leftOnly, false, true),
    { sidebarOpen: true, filesPanelOpen: true },
  );

  const rightOnly = { sidebarOpen: false, filesPanelOpen: true };
  assert.deepEqual(
    reconcileWorkspaceRailVisibility(rightOnly, false, true),
    { sidebarOpen: true, filesPanelOpen: true },
  );

  const neitherOpen = { sidebarOpen: false, filesPanelOpen: false };
  assert.deepEqual(
    reconcileWorkspaceRailVisibility(neitherOpen, false, true),
    { sidebarOpen: true, filesPanelOpen: true },
  );
});

test('opening a split collapses both the left and right rails', () => {
  const bothOpen = { sidebarOpen: true, filesPanelOpen: true };
  assert.deepEqual(
    reconcileWorkspaceRailVisibility(bothOpen, true, false),
    { sidebarOpen: false, filesPanelOpen: false },
  );
  const leftOnly = { sidebarOpen: true, filesPanelOpen: false };
  assert.deepEqual(
    reconcileWorkspaceRailVisibility(leftOnly, true, false),
    { sidebarOpen: false, filesPanelOpen: false },
  );
  assert.equal(
    reconcileWorkspaceRailVisibility(leftOnly, true, true),
    leftOnly,
    'a rail reopened during the split is not collapsed again',
  );
});
