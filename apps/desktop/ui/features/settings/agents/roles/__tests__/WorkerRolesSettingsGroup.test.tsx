import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { getHarnessInventory } from '../../../../../platform/tauri/harness/catalog.js';
import {
  orchestrationBuiltinRoles,
  orchestrationDeleteRole,
  orchestrationListRoles,
  orchestrationListSkills,
  orchestrationSaveRole,
  type Role,
} from '../../../../orchestration/public.js';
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

it('shows four default workers first, keeps hidden roles mounted, and surfaces hidden attention counts', async () => {
  const names = ['Planner', 'Builder', 'Reviewer', 'Researcher', 'Writer', 'Analyst', 'Designer', 'Verifier'];
  vi.mocked(orchestrationBuiltinRoles).mockResolvedValueOnce(names.map((name, idx): Role => ({
    id: `builtin_${name.toLowerCase()}`, slug: name.toLowerCase(), name, builtIn: true,
    summary: '', instructions: '', mutationCapability: 'mutating', plannerCapability: false,
    skillId: null, candidates: idx === 7 ? [] : [{ position: 0, interfaceMode: 'managed', harnessId: 'antigravity_cli', modelId: null, modelEffort: null }],
  })));
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkerRolesSettingsGroup />));
    for (const name of names.slice(0, 4)) expect(host.textContent).toContain(name);
    const more = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Show 4 more roles (1 needs attention)');
    expect(more).toBeDefined();
    const moreContainer = host.querySelector<HTMLElement>(`#${CSS.escape(more!.getAttribute('aria-controls')!)}`)!;
    expect(moreContainer.hidden).toBe(true);
    await act(async () => more?.click());
    expect(moreContainer.hidden).toBe(false);
    const fewer = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Show fewer roles');
    await act(async () => fewer?.click());
    expect(moreContainer.hidden).toBe(true);
    expect(moreContainer.textContent).toContain('Writer');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('shows setup guidance and cannot save an automatic route with no connected agents', async () => {
  vi.mocked(getHarnessInventory).mockRejectedValueOnce(new Error('Inventory unavailable'));
  vi.mocked(orchestrationBuiltinRoles).mockResolvedValueOnce([{
    id: 'builtin_planner', slug: 'planner', name: 'Planner', builtIn: true,
    summary: '', instructions: '', mutationCapability: 'mutating', plannerCapability: true,
    skillId: null, candidates: [],
  }]);
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkerRolesSettingsGroup />));
    const getButton = (name: string) => Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes(name));
    await act(async () => getButton('Planner')?.click());
    expect(host.textContent).toContain('Set up a coding agent in Settings > Agents to use this role.');
    expect(getButton('Add coding agent')).toBeUndefined();
    expect(getButton('Save')?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it('reloads custom roles after recovery even if the skills request still fails', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(orchestrationListRoles)
    .mockRejectedValueOnce(new Error('API unavailable'))
    .mockResolvedValueOnce([{
      id: 'custom_release_reviewer', slug: 'release-reviewer', name: 'Release reviewer', builtIn: false,
      summary: '', instructions: '', mutationCapability: 'read_only', plannerCapability: false,
      skillId: null, candidates: [],
    }]);
  vi.mocked(orchestrationListSkills)
    .mockRejectedValueOnce(new Error('API unavailable'))
    .mockRejectedValueOnce(new Error('Skills unavailable'));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkerRolesSettingsGroup reloadKey={0} />));
    expect(host.textContent).not.toContain('Release reviewer');
    await act(async () => root.render(<WorkerRolesSettingsGroup reloadKey={1} />));
    expect(host.textContent).toContain('Release reviewer');
  } finally {
    await act(async () => root.unmount());
  }
});

it('surfaces degraded route indicators, filters read-only incompatible agents, protects dirty drafts, and resets customized built-in routes', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(getHarnessInventory).mockResolvedValue({
    items: [
      { harnessId: 'antigravity_cli', displayName: 'Antigravity', enabled: true },
      { harnessId: 'codex', displayName: 'Codex', enabled: true },
      { harnessId: 'opencode', displayName: 'OpenCode', enabled: true },
    ],
  } as never);
  const degradedReviewer: Role = {
    id: 'builtin_reviewer', slug: 'reviewer', name: 'Reviewer', builtIn: true,
    summary: '', instructions: 'Review work.', mutationCapability: 'read_only', plannerCapability: false,
    skillId: null, routeDegraded: true,
    candidates: [{ position: 0, interfaceMode: 'managed', harnessId: 'antigravity_cli', modelId: null, modelEffort: null }],
  };
  vi.mocked(orchestrationBuiltinRoles).mockResolvedValueOnce([degradedReviewer]);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkerRolesSettingsGroup reloadKey={0} />));
    expect(host.textContent).toContain('Automatic (offline)');
    expect(document.body.textContent).toContain("Saved worker routes couldn't be loaded.");

    const rowBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Reviewer'))!;
    await act(async () => rowBtn.click());
    expect(host.textContent).toContain('Automatic fallback');
    const agentSelect = host.querySelector<HTMLSelectElement>('select[aria-label="Coding agent 1"]')!;
    const optionValues = Array.from(agentSelect.options).map((o) => o.value);
    expect(optionValues).toContain('codex');
    expect(optionValues).not.toContain('opencode');

    // User edits draft to add fallback, then API recovers with customized route [codex]: draft is preserved with conflict notice.
    const addFallback = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Add fallback')!;
    await act(async () => addFallback.click());
    const customizedReviewer: Role = {
      ...degradedReviewer, routeDegraded: false, routeCustomized: true,
      candidates: [{ position: 0, interfaceMode: 'managed', harnessId: 'codex', modelId: null, modelEffort: null }],
    };
    vi.mocked(orchestrationBuiltinRoles).mockResolvedValueOnce([customizedReviewer]);
    await act(async () => root.render(<WorkerRolesSettingsGroup reloadKey={1} />));
    expect(host.textContent).toContain('Use saved route');
    const saveBtn = () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Save')!;
    expect(saveBtn().disabled).toBe(true);

    const adoptBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Use saved route')!;
    await act(async () => adoptBtn.click());
    expect(host.textContent).toContain('Custom route');
    expect(host.textContent).toContain('Saved route');

    // Reset to automatic calls orchestrationDeleteRole and reloads builtins.
    vi.mocked(orchestrationDeleteRole).mockResolvedValueOnce(undefined);
    vi.mocked(orchestrationBuiltinRoles).mockResolvedValueOnce([{ ...degradedReviewer, routeDegraded: false, routeCustomized: false }]);
    const resetBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Reset to automatic')!;
    await act(async () => resetBtn.click());
    expect(orchestrationDeleteRole).toHaveBeenCalledWith('builtin_reviewer');
    expect(host.textContent).not.toContain('Custom route');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('never renders "No worker roles yet." when roles fail to load and discards stale loads across mutation epochs', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(orchestrationBuiltinRoles).mockRejectedValueOnce(new Error('offline'));
  vi.mocked(orchestrationListRoles).mockRejectedValueOnce(new Error('offline'));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<WorkerRolesSettingsGroup reloadKey={0} />));
    expect(host.textContent).not.toContain('No worker roles yet.');
    expect(host.textContent).toContain("Worker roles aren't available right now.");

    // Stale load started before deleteRole must not resurrect deleted role.
    const staleList = Promise.withResolvers<Role[]>();
    vi.mocked(orchestrationBuiltinRoles).mockResolvedValue([]);
    vi.mocked(orchestrationListRoles).mockResolvedValueOnce([{
      id: 'role_old', slug: 'old', name: 'Old custom role', builtIn: false,
      summary: '', instructions: '', mutationCapability: 'mutating', plannerCapability: false, skillId: null,
      candidates: [{ position: 0, interfaceMode: 'managed', harnessId: 'antigravity_cli', modelId: null, modelEffort: null }],
    }]).mockImplementationOnce(() => staleList.promise);
    await act(async () => root.render(<WorkerRolesSettingsGroup reloadKey={1} />));
    expect(host.textContent).toContain('Old custom role');

    await act(async () => root.render(<WorkerRolesSettingsGroup reloadKey={2} />));
    const rowBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Old custom role'))!;
    await act(async () => rowBtn.click());
    vi.mocked(orchestrationDeleteRole).mockResolvedValueOnce(undefined);
    const removeBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Remove worker role')!;
    await act(async () => removeBtn.click());
    expect(host.textContent).not.toContain('Old custom role');

    await act(async () => {
      staleList.resolve([{
        id: 'role_old', slug: 'old', name: 'Old custom role', builtIn: false,
        summary: '', instructions: '', mutationCapability: 'mutating', plannerCapability: false, skillId: null,
        candidates: [],
      }]);
      await Promise.resolve();
    });
    expect(host.textContent).not.toContain('Old custom role');
    void orchestrationSaveRole;
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
