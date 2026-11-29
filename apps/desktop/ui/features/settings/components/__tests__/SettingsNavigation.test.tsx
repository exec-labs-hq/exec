import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SettingsNavigation } from '../SettingsNavigation.js';

const notificationsMock = vi.hoisted(() => ({ unread: 0 }));

vi.mock('../../../notifications/public.js', () => ({
  useNotifications: () => ({ summary: { unread: notificationsMock.unread } }),
  badgeLabel: (unread: number) => (unread <= 0 ? null : unread > 9 ? '9+' : String(unread)),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  notificationsMock.unread = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('places Hosts directly after Agents, followed by Orchestration, and supports the full keyboard tab contract', async () => {
  const onTabChange = vi.fn();
  await act(async () => root.render(<SettingsNavigation activeTab="agents" onTabChange={onTabChange} />));

  const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const names = tabs.map((tab) => tab.textContent);
  const agentsIndex = names.indexOf('Agents');
  const hostsIndex = names.indexOf('Hosts');
  const orchestrationIndex = names.indexOf('Orchestration');
  const mcpIndex = names.indexOf('MCP connections');
  const browserControlIndex = names.indexOf('Browser Control');
  const hostsTab = tabs[hostsIndex];
  const orchestration = tabs[orchestrationIndex];
  const browserControl = tabs[browserControlIndex];

  expect(hostsIndex).toBe(agentsIndex + 1);
  expect(orchestrationIndex).toBe(hostsIndex + 1);
  expect(mcpIndex).toBe(orchestrationIndex + 1);
  expect(hostsTab?.id).toBe('settings-tab-hosts');
  expect(tabs[mcpIndex]?.id).toBe('settings-tab-mcp');
  expect(browserControlIndex).toBe(mcpIndex + 1);
  expect(orchestration?.id).toBe('settings-tab-orchestration');
  expect(browserControl?.id).toBe('settings-tab-browser');
  expect(hostsTab?.getAttribute('aria-selected')).toBe('false');

  const tablist = host.querySelector<HTMLElement>('[role="tablist"]');
  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(onTabChange).toHaveBeenLastCalledWith('hosts');
  expect(document.activeElement).toBe(hostsTab);

  await act(async () => root.render(<SettingsNavigation activeTab="hosts" onTabChange={onTabChange} />));
  expect(hostsTab?.getAttribute('aria-selected')).toBe('true');
  expect(tabs[agentsIndex]?.getAttribute('aria-selected')).toBe('false');

  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(onTabChange).toHaveBeenLastCalledWith('orchestration');
  expect(document.activeElement).toBe(orchestration);

  await act(async () => root.render(<SettingsNavigation activeTab="orchestration" onTabChange={onTabChange} />));
  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(onTabChange).toHaveBeenLastCalledWith('mcp');
  expect(document.activeElement).toBe(tabs[mcpIndex]);
  await act(async () => root.render(<SettingsNavigation activeTab="mcp" onTabChange={onTabChange} />));
  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(onTabChange).toHaveBeenLastCalledWith('browser');

  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
  expect(onTabChange).toHaveBeenNthCalledWith(5, 'general');
  expect(onTabChange).toHaveBeenNthCalledWith(6, 'permissions');
});

test('places Memory after Skills in the Settings rail', async () => {
  await act(async () => root.render(<SettingsNavigation activeTab="memory" onTabChange={vi.fn()} />));

  const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const names = tabs.map((tab) => tab.textContent);
  const skillsIndex = names.indexOf('Skills');
  const memoryIndex = names.indexOf('Memory');
  const usageIndex = names.indexOf('Usage');

  expect(memoryIndex).toBe(skillsIndex + 1);
  expect(usageIndex).toBe(memoryIndex + 1);
  expect(tabs[memoryIndex]?.id).toBe('settings-tab-memory');
  expect(tabs[memoryIndex]?.getAttribute('aria-selected')).toBe('true');
});

test('places Privacy & Data directly after Voice', async () => {
  await act(async () => root.render(<SettingsNavigation activeTab="privacy" onTabChange={vi.fn()} />));

  const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const names = tabs.map((tab) => tab.textContent);
  const privacyIndex = names.indexOf('Privacy & Data');

  expect(privacyIndex).toBe(names.indexOf('Voice and dictation') + 1);
  expect(tabs[privacyIndex]?.id).toBe('settings-tab-privacy');
  expect(tabs[privacyIndex]?.getAttribute('aria-selected')).toBe('true');
});

test('the collapsed rail keeps every section as a Tooltip-backed icon-only tab without native title', async () => {
  const onTabChange = vi.fn();
  await act(async () => root.render(<SettingsNavigation activeTab="agents" onTabChange={onTabChange} collapsed />));
  const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs).toHaveLength(15);
  expect(tabs.every((tab) => Boolean(tab.getAttribute('aria-label')) && !tab.hasAttribute('title') && tab.textContent === '')).toBe(true);
  expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
  await act(async () => tabs[2]!.click());
  expect(onTabChange).toHaveBeenCalledWith('hosts');
  await act(async () => tabs[3]!.click());
  expect(onTabChange).toHaveBeenCalledWith('orchestration');
});

test('renders distinct glyphs for MCP connections and Skills, and exposes unread count via aria-describedby in both modes', async () => {
  notificationsMock.unread = 4;
  await act(async () => root.render(<SettingsNavigation activeTab="general" onTabChange={vi.fn()} />));

  const mcpSvg = host.querySelector('#settings-tab-mcp svg')?.innerHTML;
  const skillsSvg = host.querySelector('#settings-tab-skills svg')?.innerHTML;
  expect(mcpSvg).toBeTruthy();
  expect(skillsSvg).toBeTruthy();
  expect(skillsSvg).not.toBe(mcpSvg);

  const expandedNotifications = host.querySelector<HTMLButtonElement>('#settings-tab-notifications')!;
  const descId = expandedNotifications.getAttribute('aria-describedby');
  expect(descId).toBeTruthy();
  const liveStatus = host.querySelector<HTMLElement>(`#${CSS.escape(descId!)}`);
  expect(liveStatus?.getAttribute('role')).toBe('status');
  expect(liveStatus?.getAttribute('aria-live')).toBe('polite');
  expect(liveStatus?.textContent).toBe('4 unread');
  expect(expandedNotifications.querySelector('span[aria-hidden="true"]')?.textContent).toBe('4');

  await act(async () => root.render(<SettingsNavigation activeTab="general" onTabChange={vi.fn()} collapsed />));
  const collapsedNotifications = host.querySelector<HTMLButtonElement>('#settings-tab-notifications')!;
  expect(collapsedNotifications.getAttribute('aria-label')).toBe('Notifications');
  expect(collapsedNotifications.getAttribute('aria-describedby')?.split(/\s+/)).toContain(descId);
  expect(collapsedNotifications.textContent).toBe('');
  expect(collapsedNotifications.querySelector('span[aria-hidden="true"]')?.className).toContain('size-1.5');
});
