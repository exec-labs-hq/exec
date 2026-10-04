import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../ui/', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, root), 'utf8');

test('the workspace tab create menu consolidates coding agents under a single cascading selector', () => {
  const createMenu = read('features/workspace/tabs/create-menu/components/WorkspaceTabCreateMenu.tsx');
  const primaryMenu = read('features/workspace/tabs/create-menu/components/WorkspaceTabCreatePrimaryMenu.tsx');
  const agentMenu = read('features/workspace/tabs/create-menu/components/WorkspaceTabCreateAgentMenu.tsx');
  const controller = read('features/workspace/tabs/create-menu/hooks/useWorkspaceTabCreateMenu.ts');
  const popoverMenu = read('features/workspace/components/WorkspacePopoverMenu.tsx');
  const icons = read('components/icons/catalog/navigation.ts');

  // AgentSettingsGlyph exists and is exported
  assert.match(icons, /export const AgentSettingsGlyph: IconType = Terminal;/);

  // Primary menu must present clean creation options and a single Agents button with AgentSettingsGlyph
  assert.doesNotMatch(primaryMenu, /label="New plan"/);
  assert.match(primaryMenu, /label="New markdown"/);
  assert.match(primaryMenu, /label="Agents"/);
  assert.match(primaryMenu, /icon=\{AgentSettingsGlyph\}/);
  assert.match(primaryMenu, /trailing=\{<Icon icon=\{ChevronRightGlyph\}/);
  assert.match(primaryMenu, /ariaHasPopup="menu"/);
  assert.match(primaryMenu, /ariaExpanded=\{controller\.submenuOpen\}/);

  // The primary menu does NOT contain Manage agents or dumped agent rows
  const primaryMenuSource = primaryMenu.slice(
    primaryMenu.indexOf('<WorkspacePopoverMenu'),
    primaryMenu.indexOf('</WorkspacePopoverMenu>'),
  );
  assert.doesNotMatch(primaryMenuSource, /chatAgents\.map/);
  assert.doesNotMatch(primaryMenuSource, /terminalAgents\.map/);
  assert.doesNotMatch(primaryMenuSource, /Manage agents/);

  // Cascading selector renders Managed agents, Terminal agents, and Manage agents
  assert.match(agentMenu, /<SectionLabel>Managed agents<\/SectionLabel>/);
  assert.match(agentMenu, /<SectionLabel>Terminal agents<\/SectionLabel>/);
  assert.match(agentMenu, /controller\.chatAgents\.map/);
  assert.match(agentMenu, /controller\.terminalAgents\.map/);
  assert.match(agentMenu, /label=\{controller\.nothingReady \? 'Set up a coding agent' : 'Manage agents'\}/);

  // Opens on hover or click, closes with safe triangle / intent timer
  assert.match(primaryMenu, /onMouseEnter=\{controller\.openSubmenu\}/);
  assert.match(primaryMenu, /onClick=\{controller\.toggleSubmenu\}/);
  assert.match(agentMenu, /onMouseLeave=\{controller\.scheduleCloseSubmenu\}/);
  assert.match(controller, /window\.setTimeout\(\(\) => setSubmenuOpen\(false\), 150\)/);

  // Submenu positions with viewport edge detection and flips if overflowing
  assert.match(controller, /window\.innerWidth/);
  assert.match(agentMenu, /SUBMENU_WIDTH/);

  // Click safety: popover menu does not dismiss on submenu clicks
  assert.match(primaryMenu, /additionalSafeNodes=\{\(\) => \[controller\.submenuRef\.current\]\}/);
  assert.match(popoverMenu, /additionalSafeNodes/);

  // Keyboard entry, return, and dismissal keep focus inside the expected menu.
  assert.match(controller, /event\.key === 'ArrowRight' \|\| event\.key === 'Enter'/);
  assert.match(controller, /event\.key === 'ArrowLeft' \|\| event\.key === 'Escape'/);
  assert.match(controller, /agentsRowRef\.current\?\.focus\(\)/);
  assert.match(controller, /if \(event\.key === 'Tab'\) \{[\s\S]*?onDismiss\(\);/);
  assert.match(createMenu, /useWorkspaceTabCreateMenu/);
});
