import type { IconType } from '@astryxdesign/core/Icon';

import {
  DarkModeGlyph,
  KeepAwakeGlyph,
  ProfileGlyph,
  SettingsGlyph,
  UsageGlyph,
  VoiceModeGlyph,
} from '../../../components/icons/index.js';
import { PopoverMenuRow } from '../../../components/menu/PopoverMenu.js';
import type { AccountAction, AccountActionId } from './model/account-actions.js';

const ACTION_ICONS: Readonly<Record<AccountActionId, IconType>> = {
  settings: SettingsGlyph,
  usage: UsageGlyph,
  voice: VoiceModeGlyph,
  theme: DarkModeGlyph,
  'keep-awake': KeepAwakeGlyph,
  'account-settings': ProfileGlyph,
};

/** The look of a switch. The row around it is the control, so this carries no semantics of its own. */
function SwitchTrack({ checked }: { checked: boolean }): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={`relative block h-4 w-7 shrink-0 rounded-pill border transition-colors duration-(--duration-fast) motion-reduce:transition-none ${
        checked ? 'border-primary bg-primary' : 'border-border-strong bg-muted'
      }`}
    >
      <span
        className={`absolute left-0.5 top-0.5 size-2.5 rounded-pill transition-transform duration-(--duration-fast) motion-reduce:transition-none ${
          checked ? 'translate-x-3 bg-primary-foreground' : 'bg-muted-foreground'
        }`}
      />
    </span>
  );
}

/** One account-menu action row rendered inside PopoverMenu. */
export function SidebarAccountActionRow({ action }: { action: AccountAction }): React.JSX.Element {
  const trailing = action.role === 'menuitemcheckbox'
    ? <SwitchTrack checked={action.checked === true} />
    : action.value !== undefined
      ? <span className="shrink-0 text-[11px] text-muted-foreground">{action.value}</span>
      : undefined;
  return (
    <PopoverMenuRow
      label={action.label}
      icon={ACTION_ICONS[action.id]}
      checked={action.role === 'menuitemcheckbox' ? action.checked === true : undefined}
      trailing={trailing}
      keepOpen={action.keepOpen}
      onClick={action.run}
    />
  );
}
