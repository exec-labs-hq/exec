/** Settings tabs are the public route contract with the Console shell. */
export const SETTINGS_TAB_IDS = [
  'general',
  'agents',
  'hosts',
  'orchestration',
  'mcp',
  'browser',
  'generation',
  'notifications',
  'skills',
  'memory',
  'usage',
  'voice',
  'privacy',
  'archive',
  'permissions',
] as const;

export type SettingsTab = typeof SETTINGS_TAB_IDS[number];

export function settingsTabForRoute(route: string): SettingsTab {
  if (route.startsWith('settings:')) {
    const rawTab = route.slice('settings:'.length);
    const tab = rawTab.split(/[:?]/)[0];
    if (tab === 'privacy-data') return 'privacy';
    if (tab === 'browser-control' || tab === 'browser') return 'browser';
    return SETTINGS_TAB_IDS.includes(tab as SettingsTab) ? tab as SettingsTab : 'general';
  }

  const normalized = route.split(/[:?]/)[0];
  switch (normalized) {
    case 'workspace': return 'general';
    case 'notifications': return 'notifications';
    case 'voice': return 'voice';
    case 'perms': return 'permissions';
    case 'skills': return 'skills';
    case 'settings': return 'general';
    case 'hosts': return 'hosts';
    case 'browser': return 'browser';
    case 'browser-control': return 'browser';
    default: return 'general';
  }
}

export function routeForSettingsTab(tab: SettingsTab): string {
  switch (tab) {
    case 'voice': return 'voice';
    case 'permissions': return 'perms';
    case 'notifications': return 'settings:notifications';
    case 'general': return 'settings';
    default: return `settings:${tab}`;
  }
}
