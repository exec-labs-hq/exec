import { McpSettingsPage } from '../mcp/public.js';
import { AgentSettingsPage } from '../agents/public.js';
import { HostsSettingsPage } from '../../hosts/public.js';
import { ArchiveSettingsPage } from '../archive/ArchiveSettingsPage.js';
import { GenerationSettingsPage } from '../generation/public.js';
import { OrchestrationSettingsPage } from '../orchestration/public.js';
import { SkillsSettingsPage } from '../skills/public.js';
import { MemorySettingsPage } from '../memory/public.js';
import { NotificationsPage, type NotificationView } from '../../notifications/public.js';
import { GeneralSettingsPage } from '../general/public.js';
import { VoiceSettingsPage } from '../voice/public.js';
import { PrivacyDataSettingsPage } from './PrivacyDataSettingsPage.js';
import { PermissionsSettingsPage } from './PermissionsSettingsPage.js';
import { BrowserSettingsPage } from '../browser/public.js';
import { UsagePage } from '../../usage/public.js';

import { ossProviderKeyForRoute, routeForOssProviderKey, type SettingsTab } from '../model/routes.js';

/** Maps the selected Settings route to the existing section roots. */
export function SettingsSectionContent({
  activeTab,
  userId,
  route,
  onNavigate,
  onOpenNotification,
}: {
  activeTab: SettingsTab;
  userId?: string | null | undefined;
  route?: string;
  onNavigate?: (route: string) => void;
  onOpenNotification: (view: NotificationView) => void;
}): React.JSX.Element {
  switch (activeTab) {
    case 'mcp': return <McpSettingsPage />;
    case 'agents': return <AgentSettingsPage />;
    case 'hosts': return <HostsSettingsPage />;
    case 'generation': return <GenerationSettingsPage onOpenGeneral={onNavigate ? () => onNavigate('settings') : undefined} />;
    case 'archive': return <ArchiveSettingsPage />;
    case 'orchestration': return <OrchestrationSettingsPage />;
    case 'skills': return <SkillsSettingsPage />;
    case 'memory': return <MemorySettingsPage onOpenGeneral={onNavigate ? () => onNavigate('settings') : undefined} />;
    case 'usage': return <UsagePage />;
    case 'permissions': return <PermissionsSettingsPage />;
    case 'browser':
      return (
        <BrowserSettingsPage
          autoOpenImport={Boolean(
            route && (
              route.endsWith(':import') ||
              route.includes(':import') ||
              route.includes('action=import') ||
              route.includes('import=true')
            ),
          )}
        />
      );
    case 'notifications': return <NotificationsPage onOpen={onOpenNotification} embedded />;
    case 'voice': return <VoiceSettingsPage userId={userId ?? null} onOpenKey={onNavigate ? (provider) => onNavigate(routeForOssProviderKey(provider)) : undefined} />;
    case 'privacy': return <PrivacyDataSettingsPage />;
    case 'general': return <GeneralSettingsPage focusProvider={ossProviderKeyForRoute(route)} />;
  }
}
