import { AgentSettingsPage } from '../agents/public.js';
import { OrchestrationSettingsPage } from '../orchestration/public.js';
import { SkillsSettingsPage } from '../skills/public.js';
import { NotificationsPage } from '../../notifications/public.js';
import { GeneralSettingsPage } from '../general/public.js';
import { PermissionsSettingsPage } from './PermissionsSettingsPage.js';
import { SettingsEmpty, SettingsGroup, SettingsHeader } from '../primitives/public.js';
import { PrivacyDataSettingsPage } from './PrivacyDataSettingsPage.js';
import { UsageSettingsPage } from './UsageSettingsPage.js';
import type { IconType } from '@astryxdesign/core/Icon';

import type { NotificationView } from '../../notifications/model/notification-types.js';
import { VoiceModeGlyph } from '../../../components/icons/index.js';
import type { UsageMetric, UsageOverview, UsagePeriod } from '../../usage/settings/public.js';
import type { SettingsTab } from '../model/routes.js';

export interface SettingsUsageView {
  period: UsagePeriod;
  onPeriodChange: (period: UsagePeriod) => void;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
  overview: UsageOverview;
  onProjectSelect: (projectId: string) => void;
  loading?: boolean;
  error?: string | null;
  hasData?: boolean;
  onRetry?: () => void;
}

function PlaceholderSettingsTab({
  title,
  description,
  icon,
}: {
  title: string;
  description: string;
  icon: IconType;
}): React.JSX.Element {
  return (
    <>
      <SettingsHeader id="settings-section-heading" title={title} description={description} icon={icon} />
      <SettingsGroup>
        <SettingsEmpty
          title="Nothing to configure here yet."
          description="These controls arrive in a later update. Nothing is hidden from you in the meantime."
        />
      </SettingsGroup>
    </>
  );
}

/** Maps the selected Settings route to the existing section roots. */
export function SettingsSectionContent({
  activeTab,
  usage,
  onOpenNotification,
}: {
  activeTab: SettingsTab;
  usage: SettingsUsageView;
  onOpenNotification: (view: NotificationView) => void;
}): React.JSX.Element {
  switch (activeTab) {
    case 'agents': return <AgentSettingsPage />;
    case 'orchestration': return <OrchestrationSettingsPage />;
    case 'skills': return <SkillsSettingsPage />;
    case 'usage': return <UsageSettingsPage {...usage} />;
    case 'permissions': return <PermissionsSettingsPage />;
    case 'privacy': return <PrivacyDataSettingsPage />;
    case 'notifications': return <NotificationsPage onOpen={onOpenNotification} embedded />;
    case 'voice':
      return <PlaceholderSettingsTab icon={VoiceModeGlyph} title="Voice & Audio" description="Voice controls are available here. Voice sends only your task to the selected coding conversation." />;
    case 'general': return <GeneralSettingsPage />;
  }
}
