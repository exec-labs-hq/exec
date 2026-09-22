/** Settings tabs are the public route contract with the Console shell. */
export const SETTINGS_TAB_IDS = [
  'general',
  'agents',
  'orchestration',
  'notifications',
  'skills',
  'usage',
  'voice',
  'permissions',
  'privacy',
] as const;

export type SettingsTab = typeof SETTINGS_TAB_IDS[number];

export function settingsTabForRoute(route: string): SettingsTab {
  if (route.startsWith('settings:')) {
    const tab = route.slice('settings:'.length);
    return SETTINGS_TAB_IDS.includes(tab as SettingsTab) ? tab as SettingsTab : 'general';
  }

  switch (route) {
    case 'workspace': return 'general';
    case 'notifications': return 'notifications';
    case 'voice': return 'voice';
    case 'perms': return 'permissions';
    case 'skills': return 'skills';
    case 'settings': return 'general';
    default: return 'general';
  }
}

export function routeForSettingsTab(tab: SettingsTab): string {
  switch (tab) {
    case 'voice': return 'voice';
    case 'permissions': return 'perms';
    case 'privacy': return 'settings:privacy';
    case 'notifications': return 'settings:notifications';
    case 'general': return 'settings';
    default: return `settings:${tab}`;
  }
}
