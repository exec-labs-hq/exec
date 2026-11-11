import { McpSettingsPage } from '../mcp/public.js';
import { AgentSettingsPage } from '../agents/public.js';
import { ArchiveSettingsPage } from '../archive/ArchiveSettingsPage.js';
import { GenerationSettingsPage } from '../generation/public.js';
import { OrchestrationSettingsPage } from '../orchestration/public.js';
import { SkillsSettingsPage } from '../skills/public.js';
import { MemorySettingsPage } from '../memory/public.js';
import { NotificationsPage } from '../../notifications/public.js';
import { GeneralSettingsPage } from '../general/public.js';
import { VoiceSettingsPage } from '../voice/public.js';
import { PrivacyDataSettingsPage } from './PrivacyDataSettingsPage.js';
import { PermissionsSettingsPage } from './PermissionsSettingsPage.js';
import { BrowserSettingsPage } from '../browser/public.js';
import { UsagePage } from '../../usage/public.js';

import type { NotificationView } from '../../notifications/model/notification-types.js';
import type { SettingsTab } from '../model/routes.js';

/** Maps the selected Settings route to the existing section roots. */
export function SettingsSectionContent({
  activeTab,
  route,
  onOpenNotification,
}: {
  activeTab: SettingsTab;
  route?: string;
  onOpenNotification: (view: NotificationView) => void;
}): React.JSX.Element {
  switch (activeTab) {
    case 'mcp': return <McpSettingsPage />;
    case 'agents': return <AgentSettingsPage />;
    case 'generation': return <GenerationSettingsPage />;
    case 'archive': return <ArchiveSettingsPage />;
    case 'orchestration': return <OrchestrationSettingsPage />;
    case 'skills': return <SkillsSettingsPage />;
    case 'memory': return <MemorySettingsPage />;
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
    case 'voice': return <VoiceSettingsPage />;
    case 'privacy': return <PrivacyDataSettingsPage />;
    case 'general': return <GeneralSettingsPage />;
  }
}
