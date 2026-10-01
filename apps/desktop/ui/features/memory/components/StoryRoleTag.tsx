import { SettingsStatus, type SettingsStatusTone } from '../../settings/public.js';

const ROLES: Readonly<Record<string, { label: string; tone: SettingsStatusTone }>> = {
  error: { label: 'Error', tone: 'danger' },
  retry: { label: 'Retry', tone: 'attention' },
  user_correction: { label: 'You corrected', tone: 'attention' },
  fix: { label: 'Fix', tone: 'success' },
  verification: { label: 'Verified', tone: 'success' },
  dead_end: { label: 'Dead end', tone: 'danger' },
};

export function StoryRoleTag({ role }: { role?: string | null }): React.JSX.Element | null {
  const detail = role ? ROLES[role] : undefined;
  return detail ? <SettingsStatus label={detail.label} tone={detail.tone} /> : null;
}
