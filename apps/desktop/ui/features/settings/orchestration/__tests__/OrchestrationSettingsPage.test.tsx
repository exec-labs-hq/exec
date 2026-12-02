import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { OrchestrationSettingsPage } from '../OrchestrationSettingsPage.js';

const mocks = vi.hoisted(() => ({
  orchestrationBuiltinRoles: vi.fn(),
  orchestrationDeleteRole: vi.fn(),
  orchestrationGetSettings: vi.fn(),
  orchestrationListRoles: vi.fn(),
  orchestrationListSkills: vi.fn(),
  orchestrationSaveRole: vi.fn(),
  orchestrationUpdateSettings: vi.fn(),
  getHarnessInventory: vi.fn(),
  getTerminalAgentCatalog: vi.fn(),
}));

vi.mock('../../../orchestration/public.js', () => mocks);
vi.mock('../../../../platform/tauri/harness/catalog.js', () => ({ getHarnessInventory: mocks.getHarnessInventory }));
vi.mock('../../../../platform/tauri/terminal/catalog.js', () => ({ getTerminalAgentCatalog: mocks.getTerminalAgentCatalog }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.orchestrationGetSettings.mockResolvedValue({ delegationEnabled: true, openTabsInBackground: false, rsiSwarmEnabled: false });
  mocks.orchestrationUpdateSettings.mockResolvedValue({ delegationEnabled: false, openTabsInBackground: false, rsiSwarmEnabled: false });
  mocks.orchestrationBuiltinRoles.mockResolvedValue([{
    id: 'builtin_planner', builtIn: true, slug: 'planner', name: 'Planner', summary: 'Plans a bounded task.', instructions: '',
    mutationCapability: 'read_only', plannerCapability: true, skillId: null,
    candidates: [{ position: 0, interfaceMode: 'managed', harnessId: 'codex', modelId: null, modelEffort: null }],
  }]);
  mocks.orchestrationListRoles.mockResolvedValue([{
    id: 'role_reviewer', builtIn: false, slug: 'reviewer', name: 'Reviewer', summary: 'Reviews a change.', instructions: '',
    mutationCapability: 'read_only', plannerCapability: false, skillId: null,
    candidates: [{ position: 0, interfaceMode: 'managed', harnessId: 'codex', modelId: null, modelEffort: null }],
  }]);
  mocks.orchestrationListSkills.mockResolvedValue([]);
  mocks.getHarnessInventory.mockResolvedValue({ items: [] });
  mocks.getTerminalAgentCatalog.mockResolvedValue({ items: [] });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('keeps delegation controls and built-in and workspace worker roles together', async () => {
  await act(async () => root.render(<OrchestrationSettingsPage />));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  expect(host.querySelector('#orchestration-heading')?.textContent).toBe('Orchestration');
  expect(host.textContent).toContain('Let a chat delegate work');
  expect(host.textContent).toContain('Worker roles');
  expect(host.textContent).toContain('Planner');
  expect(host.textContent).toContain('Reviewer');

  const off = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find((button) => button.textContent === 'Off');
  await act(async () => off?.click());
  expect(mocks.orchestrationUpdateSettings).toHaveBeenCalledWith({ delegationEnabled: false, openTabsInBackground: false, rsiSwarmEnabled: false });
});

test('retrying after an API outage also restores saved worker roles', async () => {
  const unavailable = { code: 'cloud_unavailable', message: 'Connection failed', retryable: true };
  mocks.orchestrationGetSettings.mockRejectedValueOnce(unavailable);
  mocks.orchestrationListRoles.mockRejectedValueOnce(unavailable);
  mocks.orchestrationListSkills.mockRejectedValueOnce(unavailable);

  await act(async () => root.render(<OrchestrationSettingsPage />));
  expect(host.textContent).toContain('Planner');
  expect(host.textContent).not.toContain('Reviewer');
  const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
  expect(retry).toBeDefined();
  await act(async () => retry!.click());

  expect(host.textContent).toContain('Let a chat delegate work');
  expect(host.textContent).toContain('Reviewer');
  expect(mocks.orchestrationListSkills).toHaveBeenCalledTimes(2);
});
