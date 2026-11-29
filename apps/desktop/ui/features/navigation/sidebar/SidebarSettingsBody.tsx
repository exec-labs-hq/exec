import { SettingsNavigation, type SettingsTab } from '../../settings/public.js';

interface SidebarSettingsBodyProps {
  settings: { activeTab: SettingsTab; onTabChange: (tab: SettingsTab) => void };
  collapsed: boolean;
}

/**
 * Settings sections in the sidebar's body; the shared footer in SidebarHost keeps voice and account mounted.
 */
export function SidebarSettingsBody({ settings, collapsed }: SidebarSettingsBodyProps): React.JSX.Element {
  return (
    <>
      <SettingsNavigation activeTab={settings.activeTab} onTabChange={settings.onTabChange} collapsed={collapsed} />
    </>
  );
}
