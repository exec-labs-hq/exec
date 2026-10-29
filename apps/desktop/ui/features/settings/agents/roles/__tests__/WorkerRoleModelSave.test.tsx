import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Role, RoleInput } from '../../../../orchestration/public.js';
import { orchestrationSaveRole } from '../../../../orchestration/public.js';
import { BuiltinRoleRouteEditor } from '../BuiltinRoleRouteEditor.js';
import { availableWorkerAgents } from '../model.js';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn() }));

let host: HTMLDivElement;
let root: Root;
const models = [
  { id: 'provider/default', displayName: 'Default reasoning model', isDefault: true,
    defaultEffort: 'medium', efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] },
  { id: 'provider/other', displayName: 'Other model', isDefault: false },
];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.invoke.mockReset().mockImplementation(async (command: string, args: { role?: RoleInput }) => {
    if (command === 'orchestration_worker_models') return { models };
    if (command === 'orchestration_known_models') return [];
    if (command === 'orchestration_save_role') return args.role;
    throw new Error(`Unexpected command: ${command}`);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(modelId: string | null = null, modelEffort: string | null = null): Promise<void> {
  const role: Role = {
    id: 'builtin_designer', builtIn: true, slug: 'designer', name: 'Designer',
    summary: 'Shapes usable experiences.', instructions: 'Respect the design system.',
    mutationCapability: 'mutating', plannerCapability: false, canDelegate: false, skillId: null,
    candidates: [{ position: 0, interfaceMode: 'managed', harnessId: 'pi', modelId, modelEffort }],
  };
  await act(async () => root.render(
    <BuiltinRoleRouteEditor role={role} agents={availableWorkerAgents()} onSave={async (input) => { await orchestrationSaveRole(input); }} />,
  ));
}

async function click(selector: string): Promise<void> {
  const target = host.querySelector<HTMLElement>(selector);
  expect(target).not.toBeNull();
  await act(async () => target?.click());
}

async function save(expectedModel: string | null, expectedEffort: string | null): Promise<void> {
  const button = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === 'Save');
  expect(button).toBeDefined();
  await act(async () => button?.click());
  expect(mocks.invoke).toHaveBeenCalledWith('orchestration_save_role', {
    role: expect.objectContaining({
      id: 'builtin_designer',
      candidates: [{ interfaceMode: 'managed', harnessId: 'pi', modelId: expectedModel, modelEffort: expectedEffort }],
    }),
  });
}

it('pins the default model when the person selects its reasoning effort', async () => {
  await render();
  await click('button[aria-label="Model for agent 1"]');
  const slider = host.querySelector('[role="slider"]');
  expect(slider).not.toBeNull();
  await act(async () => slider?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  await save('provider/default', 'high');
});

it('keeps a model id when selecting the catalog default with reasoning effort', async () => {
  await render('provider/other');
  await click('button[aria-label="Model for agent 1"]');
  const option = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]'))
    .find((item) => item.textContent?.includes('Default reasoning model'));
  expect(option).toBeDefined();
  await act(async () => option?.click());
  await save('provider/default', 'medium');
});

it('repairs an earlier default-model effort once the real catalog resolves', async () => {
  await render(null, 'medium');
  await save('provider/default', 'medium');
});

it('preserves an untouched dynamic default without selecting an effort', async () => {
  await render();
  await save(null, null);
});
