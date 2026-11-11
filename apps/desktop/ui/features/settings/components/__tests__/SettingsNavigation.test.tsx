import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SettingsNavigation } from '../SettingsNavigation.js';

vi.mock('../../../notifications/public.js', () => ({
  useNotifications: () => ({ summary: { unread: 0 } }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('places Orchestration directly after Agents and supports the full keyboard tab contract', async () => {
  const onTabChange = vi.fn();
  await act(async () => root.render(<SettingsNavigation activeTab="agents" onTabChange={onTabChange} />));

  const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const names = tabs.map((tab) => tab.textContent);
  const agentsIndex = names.indexOf('Agents');
  const orchestrationIndex = names.indexOf('Orchestration');
  const mcpIndex = names.indexOf('MCP connections');
  const browserControlIndex = names.indexOf('Browser Control');
  const orchestration = tabs[orchestrationIndex];
  const browserControl = tabs[browserControlIndex];

  expect(orchestrationIndex).toBe(agentsIndex + 1);
  expect(mcpIndex).toBe(orchestrationIndex + 1);
  expect(tabs[mcpIndex]?.id).toBe('settings-tab-mcp');
  expect(browserControlIndex).toBe(mcpIndex + 1);
  expect(orchestration?.id).toBe('settings-tab-orchestration');
  expect(browserControl?.id).toBe('settings-tab-browser');
  expect(orchestration?.getAttribute('aria-selected')).toBe('false');

  const tablist = host.querySelector<HTMLElement>('[role="tablist"]');
  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(onTabChange).toHaveBeenLastCalledWith('orchestration');
  expect(document.activeElement).toBe(orchestration);

  await act(async () => root.render(<SettingsNavigation activeTab="orchestration" onTabChange={onTabChange} />));
  expect(orchestration?.getAttribute('aria-selected')).toBe('true');
  expect(tabs[agentsIndex]?.getAttribute('aria-selected')).toBe('false');

  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(onTabChange).toHaveBeenLastCalledWith('mcp');
  expect(document.activeElement).toBe(tabs[mcpIndex]);
  await act(async () => root.render(<SettingsNavigation activeTab="mcp" onTabChange={onTabChange} />));
  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(onTabChange).toHaveBeenLastCalledWith('browser');

  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
  await act(async () => tablist?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
  expect(onTabChange).toHaveBeenNthCalledWith(4, 'general');
  expect(onTabChange).toHaveBeenNthCalledWith(5, 'permissions');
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

  expect(privacyIndex).toBe(names.indexOf('Voice') + 1);
  expect(tabs[privacyIndex]?.id).toBe('settings-tab-privacy');
  expect(tabs[privacyIndex]?.getAttribute('aria-selected')).toBe('true');
});
