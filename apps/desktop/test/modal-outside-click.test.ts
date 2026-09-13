/**
 * Modal outside-click dismissal and agent sessions ordering contracts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const modalSource = readFileSync(
  new URL('../ui/console/modals/Modal.tsx', import.meta.url),
  'utf8',
);

const paneSource = readFileSync(
  new URL('../ui/console/agent-sessions/AgentSessionsPane.tsx', import.meta.url),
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
  const scrollerIndex = paneSource.indexOf('ref={scrollerRef}');
  const groupsIndex = paneSource.indexOf('groups.map');
  const loadingMoreIndex = paneSource.indexOf('Loading more sessions');
  const scrollerCloseIndex = paneSource.indexOf('</div>', loadingMoreIndex);
  const coverageListIndex = paneSource.lastIndexOf('<CoverageList');

  assert.ok(scrollerIndex > 0, 'scroller exists');
  assert.ok(groupsIndex > scrollerIndex, 'groups are inside scroller');
  assert.ok(scrollerCloseIndex > groupsIndex, 'scroller closes after session groups and loading indicator');
  assert.ok(coverageListIndex > scrollerCloseIndex, 'Checked agents CoverageList is docked at the bottom outside the scroller');
});

test('AgentSessionsPane opens only Today by default', () => {
  assert.match(paneSource, /RECENT_GROUPS: ReadonlySet<string> = new Set\(\[COPY\.today\]\)/);
  assert.doesNotMatch(paneSource, /RECENT_GROUPS.*COPY\.yesterday/);
});

test('AgentSessionsPane supports bottom toggle for Checked agents defaulting to collapsed', () => {
  // Verifies default collapsed state
  assert.match(paneSource, /const \[coverageExpanded, setCoverageExpanded\] = useState\(false\);/);
  // Verifies toggle passed to CoverageList
  assert.match(paneSource, /expanded=\{coverageExpanded\}/);
  assert.match(paneSource, /onToggleExpanded=\{/);
  // Verifies accessible collapsible container with fluid transition
  assert.match(paneSource, /aria-expanded=\{expanded\}/);
  assert.match(paneSource, /gridTemplateRows: expanded \? '1fr' : '0fr'/);
  assert.match(paneSource, /motion-reduce:transition-none/);
});

