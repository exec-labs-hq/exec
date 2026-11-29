import { expect, test } from 'vitest';
import { AppWindow, Terminal, Workflow } from 'lucide-react';

import { AgentSettingsGlyph, BrowserGlyph, OrchestrationGlyph } from '../../../../components/icons/index.js';
import { routeForSettingsTab, settingsTabForRoute } from '../routes.js';

test('Settings routes retain their legacy aliases and safe fallback', () => {
  expect(settingsTabForRoute('settings')).toBe('general');
  expect(settingsTabForRoute('workspace')).toBe('general');
  expect(settingsTabForRoute('voice')).toBe('voice');
  expect(settingsTabForRoute('perms')).toBe('permissions');
  expect(settingsTabForRoute('settings:mcp')).toBe('mcp');
  expect(settingsTabForRoute('settings:hosts')).toBe('hosts');
  expect(settingsTabForRoute('hosts')).toBe('hosts');
  expect(settingsTabForRoute('settings:orchestration')).toBe('orchestration');
  expect(settingsTabForRoute('settings:generation')).toBe('generation');
  expect(settingsTabForRoute('settings:memory')).toBe('memory');
  expect(settingsTabForRoute('settings:archive')).toBe('archive');
  expect(settingsTabForRoute('settings:browser')).toBe('browser');
  expect(settingsTabForRoute('settings:browser:import')).toBe('browser');
  expect(settingsTabForRoute('settings:browser-control')).toBe('browser');
  expect(settingsTabForRoute('settings:browser-control:import')).toBe('browser');
  expect(settingsTabForRoute('settings:privacy')).toBe('privacy');
  expect(settingsTabForRoute('settings:privacy-data')).toBe('privacy');
  expect(settingsTabForRoute('settings:retired')).toBe('general');
});

test('Settings tabs retain their navigation route forms', () => {
  expect(routeForSettingsTab('general')).toBe('settings');
  expect(routeForSettingsTab('voice')).toBe('voice');
  expect(routeForSettingsTab('permissions')).toBe('perms');
  expect(routeForSettingsTab('notifications')).toBe('settings:notifications');
  expect(routeForSettingsTab('hosts')).toBe('settings:hosts');
  expect(routeForSettingsTab('skills')).toBe('settings:skills');
  expect(routeForSettingsTab('orchestration')).toBe('settings:orchestration');
  expect(routeForSettingsTab('generation')).toBe('settings:generation');
  expect(routeForSettingsTab('memory')).toBe('settings:memory');
  expect(routeForSettingsTab('archive')).toBe('settings:archive');
  expect(routeForSettingsTab('browser')).toBe('settings:browser');
  expect(routeForSettingsTab('privacy')).toBe('settings:privacy');
});

test('Agents, Orchestration, and Browser settings use distinct role-specific glyphs', () => {
  expect(AgentSettingsGlyph).toBe(Terminal);
  expect(OrchestrationGlyph).toBe(Workflow);
  expect(BrowserGlyph).toBe(AppWindow);
  expect(OrchestrationGlyph).not.toBe(AgentSettingsGlyph);
  expect(BrowserGlyph).not.toBe(OrchestrationGlyph);
  expect(BrowserGlyph).not.toBe(AgentSettingsGlyph);
});
