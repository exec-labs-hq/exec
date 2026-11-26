import { keepAwakeLabel, nextKeepAwakeMode } from '../../../resources/public.js';
import { VOICE_LABELS } from '../../../voice/public.js';
import type { SidebarShortcuts } from '../model.js';

/** Menu sections, in order. Each section is separated from the next by a hairline. */
export type AccountActionGroup = 'go' | 'preferences' | 'account';

export type AccountActionId = 'settings' | 'usage' | 'voice' | 'theme' | 'keep-awake' | 'account-settings';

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
  onOpenProfile: () => void;
}

/**
 * The account menu's actions after the workspace list. Without shortcuts the menu is only
 * Settings and Account settings, which is all a caller with no app chrome can offer.
 */
export function buildAccountActions({ shortcuts, onOpenSettings, onOpenProfile }: AccountActionInput): AccountAction[] {
  const actions: AccountAction[] = [];
  if (onOpenSettings) {
    actions.push({ id: 'settings', label: 'Settings', group: 'go', role: 'menuitem', keepOpen: false, run: onOpenSettings });
  }
  if (shortcuts) {
    actions.push({ id: 'usage', label: 'Usage', group: 'go', role: 'menuitem', keepOpen: false, run: shortcuts.onOpenUsage });
    if (shortcuts.voice) {
      const { live, onToggle } = shortcuts.voice;
      actions.push({ id: 'voice', label: live ? VOICE_LABELS.end : VOICE_LABELS.talk, group: 'go', role: 'menuitem', keepOpen: false, run: onToggle });
    }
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
  actions.push({ id: 'account-settings', label: 'Account settings', group: 'account', role: 'menuitem', keepOpen: false, run: onOpenProfile });
  return actions;
}
