/** Narrow tab-navigation port for feature consumers outside Workspace. */
export { revealWorkspaceSplitTab } from './model/reveal-split-tab.js';
export type { WorkspaceSplit } from './model/selectWorkspaceLayout.js';
export {
  useWorkspaceTabNavigation,
  type WorkspaceTabNavigationPort,
} from './useWorkspaceTabNavigation.js';
export {
  WorkspaceTabCreateMenu,
  type WorkspaceTabCreateMenuProps,
  type WorkspaceTabCreateMenuTarget,
} from './create-menu/public.js';
