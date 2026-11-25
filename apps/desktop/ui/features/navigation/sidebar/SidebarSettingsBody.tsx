import { Icon } from '@astryxdesign/core/Icon';

import { BackGlyph } from '../../../components/icons/index.js';
import { RailButton } from '../../../components/layout/RailButton.js';
import { SettingsNavigation, type SettingsTab } from '../../settings/public.js';

interface SidebarSettingsBodyProps {
  settings: { activeTab: SettingsTab; onTabChange: (tab: SettingsTab) => void; onClose: () => void };
  collapsed: boolean;
}

/**
 * Settings sections in the sidebar's body; the shared footer in SidebarHost keeps voice and account mounted.
 */
export function SidebarSettingsBody({ settings, collapsed }: SidebarSettingsBodyProps): React.JSX.Element {
  return (
    <>
      <RailButton
        active={false}
        collapsed={collapsed}
        icon={<Icon icon={BackGlyph} size="sm" color="inherit" />}
        label="Back to app"
        onClick={settings.onClose}
      />
      <SettingsNavigation activeTab={settings.activeTab} onTabChange={settings.onTabChange} collapsed={collapsed} />
    </>
  );
}
