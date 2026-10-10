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
