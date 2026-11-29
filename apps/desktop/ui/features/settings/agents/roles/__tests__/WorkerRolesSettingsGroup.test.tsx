import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkerRolesSettingsGroup } from '../WorkerRolesSettingsGroup.js';

vi.mock('../../../../orchestration/public.js', () => ({
  orchestrationBuiltinRoles: vi.fn().mockResolvedValue([]),
  orchestrationListRoles: vi.fn().mockResolvedValue([]),
  orchestrationListSkills: vi.fn().mockResolvedValue([]),
  orchestrationSaveRole: vi.fn(),
  orchestrationDeleteRole: vi.fn(),
  orchestrationWorkerModels: vi.fn().mockResolvedValue({ models: [] }),
  orchestrationKnownModels: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../../../../platform/tauri/harness/catalog.js', () => ({
  getHarnessInventory: vi.fn().mockResolvedValue({ items: [{ harnessId: 'antigravity_cli', displayName: 'Antigravity', enabled: true }] }),
}));
vi.mock('../../../../../platform/tauri/terminal/catalog.js', () => ({
  getTerminalAgentCatalog: vi.fn().mockResolvedValue({ items: [] }),
}));

it('starts new roles with Antigravity and compatible write access', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkerRolesSettingsGroup />));
    const create = host.querySelector<HTMLButtonElement>('button[aria-label="New worker role"]')
      ?? Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'New worker role');
    expect(create).toBeDefined();
    await act(async () => create?.click());
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Access"]')?.value).toBe('mutating');
    expect(host.textContent).toContain('Antigravity');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
