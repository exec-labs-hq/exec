import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const conversationComposition = read('../ui/app/console/composition/runtime/useConsoleConversationCore.ts');
const stripRenderer = read('../ui/app/console/composition/render/useWorkspaceTabStripRenderer.tsx');
const navigation = read('../ui/features/workspace/tabs/useWorkspaceTabNavigation.ts');
const composerRuntime = read('../ui/features/conversations/composer/hooks/useComposerRuntime.ts');
const composerDestination = read('../ui/features/conversations/composer/workspace/useWorkspaceComposerDestination.ts');
const strip = read('../ui/features/workspace/tabs/WorkspaceTabStrip.tsx');
const list = read('../ui/features/workspace/tabs/WorkspaceTabStripList.tsx');
const menus = read('../ui/features/workspace/tabs/WorkspaceTabStripMenus.tsx');

test('workspace tab activation keeps Plan leave confirmation and route-owned state updates', () => {
  assert.match(conversationComposition, /useComposerRuntime\(\{/);
  assert.match(conversationComposition, /workspace: \{[\s\S]*?confirmLeave: shell\.confirmLeave,[\s\S]*?setActiveThreadId: workspace\.setActiveThreadId,[\s\S]*?setWorkspaceRailVisibility: workspace\.setWorkspaceRailVisibility,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,/);
  assert.match(composerRuntime, /type WorkspaceState = Omit<[\s\S]*?WorkspaceComposerDestinationStatePort/);
  assert.match(composerRuntime, /type WorkspaceActions = Omit<[\s\S]*?WorkspaceComposerDestinationActionsPort/);
  assert.match(composerRuntime, /useWorkspaceComposerDestination\(\{[\s\S]*?\.\.\.workspace,[\s\S]*?\}, \{[\s\S]*?\.\.\.workspaceActions,/);
  assert.match(composerDestination, /const tabNavigation = useWorkspaceTabNavigation\(\{[\s\S]*?activeWorkspaceTab: state\.activeWorkspaceTab,[\s\S]*?confirmLeave: actions\.confirmLeave,[\s\S]*?setActiveThreadId: actions\.setActiveThreadId,[\s\S]*?setWorkspaceRailVisibility: actions\.setWorkspaceRailVisibility,[\s\S]*?setWorkspaceTabs: actions\.setWorkspaceTabs,[\s\S]*?workspaceTabs: state\.workspaceTabs,/);
  assert.match(composerDestination, /activateWorkspaceTab: tabNavigation\.activateWorkspaceTab,/);
  assert.match(navigation, /if \(tab\.kind === 'chat' && tab\.threadId\) setActiveThreadId\(tab\.threadId\);/);
  assert.match(navigation, /if \(tab\.kind === 'plan'\) \{[\s\S]*?filesPanelOpen: true/);
  assert.match(navigation, /if \(activeWorkspaceTab\?\.kind === 'plan'\) \{[\s\S]*?confirmLeave\(\)\.then\(\(mayLeave\) => \{ if \(mayLeave\) activate\(\); \}\)/);
  assert.match(navigation, /setWorkspaceTabs\(\(current\) => activateTab\(current, id\)\)/);
});

test('the final strip preserves keyboard navigation, menus, and split actions', () => {
  assert.match(stripRenderer, /<WorkspaceTabStrip[\s\S]*?onSplit=\{workspaceCommands\.moveWorkspaceTabToSplit\}/);
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
    assert.match(strip, new RegExp(`'${key}'`));
  }
  assert.match(list, /role="tablist"/);
  assert.match(list, /role="tab"/);
  assert.match(menus, /<WorkspaceTabContextMenu/);
  assert.match(menus, /<WorkspaceTabCreateMenu/);
  assert.doesNotMatch(menus, /console\/WorkspaceTabCreateMenu/);
  assert.match(menus, /onSplit=\{onSplit\}/);
});

test('a tab bottom edge carries worker identity and a working spinner without a label', () => {
  // The renderer feeds only genuinely working chat conversations into the set.
  assert.match(stripRenderer, /state === 'working' \|\| state === 'creating'/);
  assert.match(stripRenderer, /workingTabIds=\{workingChatTabIds\(tabs, root\.harnessConversationStates\)\}/);
  // Motion outranks active colour outranks the delegated resting line.
  assert.match(list, /if \(working\) \{[\s\S]*?tab-work-sweep/);
  assert.match(list, /if \(active\) \{[\s\S]*?bg-foreground/);
  assert.match(list, /if \(delegated\) \{[\s\S]*?bg-agent\/40/);
  // No role label was introduced onto the tab.
  assert.doesNotMatch(list, /roleName/);
});
