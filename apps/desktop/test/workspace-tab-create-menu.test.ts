import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../ui/', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

test('the workspace tab create menu consolidates coding agents under a single cascading selector', () => {
  const createMenu = read('console/WorkspaceTabCreateMenu.tsx');
  const popoverMenu = read('console/WorkspacePopoverMenu.tsx');
  const icons = read('shared/icons.ts');

  // AgentGlyph exists and is exported
  assert.match(icons, /export const AgentGlyph: IconType = Sparkles;/);

  // Primary menu must present clean creation options and a single Agents button with AgentGlyph
  assert.match(createMenu, /label="New plan"/);
  assert.match(createMenu, /label="New markdown"/);
  assert.match(createMenu, /label="Agents"/);
  assert.match(createMenu, /icon=\{AgentGlyph\}/);
  assert.match(createMenu, /trailing=\{<Icon icon=\{ChevronRightGlyph\}/);
  assert.match(createMenu, /ariaHasPopup="menu"/);
  assert.match(createMenu, /ariaExpanded=\{submenuOpen\}/);

  // The primary menu does NOT contain Manage agents or dumped agent rows
  const primaryMenu = createMenu.slice(
    createMenu.indexOf('<WorkspacePopoverMenu'),
    createMenu.indexOf('</WorkspacePopoverMenu>'),
  );
  assert.doesNotMatch(primaryMenu, /chatAgents\.map/);
  assert.doesNotMatch(primaryMenu, /terminalAgents\.map/);
  assert.doesNotMatch(primaryMenu, /Manage agents/);

  // Cascading selector renders Managed agents, Terminal agents, and Manage agents
  assert.match(createMenu, /<SectionLabel>Managed agents<\/SectionLabel>/);
  assert.match(createMenu, /<SectionLabel>Terminal agents<\/SectionLabel>/);
  assert.match(createMenu, /chatAgents\.map/);
  assert.match(createMenu, /terminalAgents\.map/);
  assert.match(createMenu, /label=\{nothingReady \? 'Set up a coding agent' : 'Manage agents'\}/);

  // Opens on hover or click, closes with safe triangle / intent timer
  assert.match(createMenu, /onMouseEnter=\{openSubmenu\}/);
  assert.match(createMenu, /onClick=\{\(\) => \{[\s\S]*?setSubmenuOpen/);
  assert.match(createMenu, /scheduleCloseSubmenu/);

  // Submenu positions with viewport edge detection and flips if overflowing
  assert.match(createMenu, /window\.innerWidth/);
  assert.match(createMenu, /SUBMENU_WIDTH/);

  // Click safety: popover menu does not dismiss on submenu clicks
  assert.match(createMenu, /additionalSafeNodes=\{\(\) => \[submenuRef\.current\]\}/);
  assert.match(popoverMenu, /additionalSafeNodes/);
});
