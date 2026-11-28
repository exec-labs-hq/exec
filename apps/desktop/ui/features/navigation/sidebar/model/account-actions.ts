import { keepAwakeLabel, nextKeepAwakeMode } from '../../../resources/public.js';
import type { SidebarShortcuts } from '../model.js';

/** Menu sections, in order. Each section is separated from the next by a hairline. */
export type AccountActionGroup = 'go' | 'preferences';

export type AccountActionId = 'settings' | 'usage' | 'theme' | 'keep-awake';

export interface AccountAction {
  id: AccountActionId;
  label: string;
  group: AccountActionGroup;
  /** A toggle reads as a checkbox to assistive tech; everything else is a plain item. */
  role: 'menuitem' | 'menuitemcheckbox';
  checked?: boolean;
  /** Trailing text for a value that cycles, such as the keep-awake mode. */
  value?: string;
  /** A preference stays open so the result is visible where it was changed. */
  keepOpen: boolean;
  run: () => void;
}

interface AccountActionInput {
  shortcuts: SidebarShortcuts | undefined;
  onOpenSettings: (() => void) | undefined;
}

/**
 * The account menu's actions after the workspace list. Without shortcuts the menu is only
 * Settings, which is all a caller with no app chrome can offer. Account management lives in Settings.
 */
export function buildAccountActions({ shortcuts, onOpenSettings }: AccountActionInput): AccountAction[] {
  const actions: AccountAction[] = [];
  if (onOpenSettings) {
    actions.push({ id: 'settings', label: 'Settings', group: 'go', role: 'menuitem', keepOpen: false, run: onOpenSettings });
  }
  if (shortcuts) {
    actions.push({ id: 'usage', label: 'Usage', group: 'go', role: 'menuitem', keepOpen: false, run: shortcuts.onOpenUsage });
    actions.push({
      id: 'theme', label: 'Dark mode', group: 'preferences', role: 'menuitemcheckbox',
      checked: shortcuts.themeMode === 'dark', keepOpen: true, run: shortcuts.onToggleTheme,
    });
    const { supported, mode, active, onChange } = shortcuts.keepAwake;
    if (supported) {
      actions.push({
        id: 'keep-awake', label: 'Keep awake', group: 'preferences', role: 'menuitem',
        value: keepAwakeLabel(mode, active), keepOpen: true, run: () => onChange(nextKeepAwakeMode(mode)),
      });
    }
  }
  return actions;
}
