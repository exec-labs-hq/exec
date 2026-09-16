/**
 * Modal outside-click dismissal and agent sessions ordering contracts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const modalSource = readFileSync(
  new URL('../ui/components/Modal.tsx', import.meta.url),
  'utf8',
);

const paneSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/agent-sessions/AgentSessionsPane.tsx', import.meta.url),
  'utf8',
);
const listSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/agent-sessions/AgentSessionsList.tsx', import.meta.url),
  'utf8',
);
const coverageListSource = readFileSync(
  new URL('../ui/features/agent-sessions/components/AgentSessionCoverageList.tsx', import.meta.url),
  'utf8',
);
const paneControllerSource = readFileSync(
  new URL('../ui/features/agent-sessions/hooks/useAgentSessionPaneController.ts', import.meta.url),
  'utf8',
);
const dateGroupsSource = readFileSync(
  new URL('../ui/features/agent-sessions/model/date-groups.ts', import.meta.url),
  'utf8',
);

test('Modal component defaults to purpose="info" for full backdrop dismissal', () => {
  // Astryx Dialog disables backdrop clicks when purpose="form".
  // Setting purpose="info" enables backdrop clicks.
  assert.match(modalSource, /purpose = 'info'/);
  assert.match(modalSource, /purpose=\{purpose\}/);
});

test('Modal component implements defensive pointer-based outside click dismissal', () => {
  // Verifies that clicks outside the bounding rect trigger onClose
  assert.match(modalSource, /getBoundingClientRect\(\)/);
  assert.match(modalSource, /pointerDownOutside/);
  assert.match(modalSource, /addEventListener\('pointerdown'/);
  assert.match(modalSource, /addEventListener\('pointerup'/);
});

test('AgentSessionsPane docks Checked agents at the bottom of the pane outside the scrollable sessions', () => {
  const sessionsListIndex = paneSource.indexOf('<AgentSessionsList');
  const coverageListIndex = paneSource.indexOf('<AgentSessionCoverageList');
  const scrollerIndex = listSource.indexOf('ref={scrollerRef}');
  const groupsIndex = listSource.indexOf('groups.map');
  const loadingMoreIndex = listSource.indexOf('Loading more sessions');

  assert.ok(sessionsListIndex > 0, 'scrollable session list exists');
  assert.ok(coverageListIndex > sessionsListIndex, 'Checked agents CoverageList is docked after the session list');
  assert.ok(scrollerIndex > 0, 'session list owns the scroller');
  assert.ok(groupsIndex > scrollerIndex, 'groups are inside scroller');
  assert.ok(loadingMoreIndex > groupsIndex, 'loading indicator remains inside the scrollable list');
});

test('AgentSessionsPane opens only Today by default', () => {
  assert.match(dateGroupsSource, /RECENT_GROUPS: ReadonlySet<string> = new Set\(\[COPY\.today\]\)/);
  assert.doesNotMatch(dateGroupsSource, /RECENT_GROUPS.*COPY\.yesterday/);
});

test('AgentSessionsPane supports bottom toggle for Checked agents defaulting to collapsed', () => {
  // Verifies default collapsed state
  assert.match(paneControllerSource, /const \[coverageExpanded, setCoverageExpanded\] = useState\(false\);/);
  // Verifies toggle passed to the final coverage view
  assert.match(paneSource, /expanded=\{controller\.coverageExpanded\}/);
  assert.match(paneSource, /onToggleExpanded=\{controller\.toggleCoverageExpanded\}/);
  // Verifies accessible collapsible container with fluid transition
  assert.match(coverageListSource, /aria-expanded=\{expanded\}/);
  assert.match(coverageListSource, /gridTemplateRows: expanded \? '1fr' : '0fr'/);
  assert.match(coverageListSource, /motion-reduce:transition-none/);
});
