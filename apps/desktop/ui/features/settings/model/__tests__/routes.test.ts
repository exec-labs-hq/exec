import { expect, test } from 'vitest';
import { Terminal } from 'lucide-react';

import { AgentSettingsGlyph } from '../../../../components/icons/index.js';
import { routeForSettingsTab, settingsTabForRoute } from '../routes.js';

test('Settings routes retain their legacy aliases and safe fallback', () => {
  expect(settingsTabForRoute('settings')).toBe('general');
  expect(settingsTabForRoute('workspace')).toBe('general');
  expect(settingsTabForRoute('voice')).toBe('voice');
  expect(settingsTabForRoute('perms')).toBe('permissions');
  expect(settingsTabForRoute('settings:privacy')).toBe('privacy');
  expect(settingsTabForRoute('settings:retired')).toBe('general');
});

test('Settings tabs retain their navigation route forms', () => {
  expect(routeForSettingsTab('general')).toBe('settings');
  expect(routeForSettingsTab('voice')).toBe('voice');
  expect(routeForSettingsTab('permissions')).toBe('perms');
  expect(routeForSettingsTab('notifications')).toBe('settings:notifications');
  expect(routeForSettingsTab('skills')).toBe('settings:skills');
});

test('Agents settings tab uses Terminal glyph', () => {
  expect(AgentSettingsGlyph).toBe(Terminal);
});

