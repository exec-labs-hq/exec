import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NavigationGuardContext, type LeaveGuard } from '../../../../../components/navigation-guard/public.js';
import { BuiltinRoleRouteEditor } from '../BuiltinRoleRouteEditor.js';
import { RoleEditor } from '../RoleEditor.js';
import { availableWorkerAgents } from '../model.js';
import type { Role, RoleInput } from '../../../../orchestration/public.js';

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
  vi.clearAllMocks();
});

describe('RoleEditor and BuiltinRoleRouteEditor effort preservation on save', () => {
  const agents = availableWorkerAgents();

  it('BuiltinRoleRouteEditor saves candidates with configured modelEffort', async () => {
    const role: Role = {
      id: 'builtin_planner',
      builtIn: true,
      slug: 'planner',
      name: 'Planner',
      summary: 'Plans work.',
      instructions: 'Do planning.',
      mutationCapability: 'read_only',
      plannerCapability: true,
      canDelegate: true,
      skillId: null,
      candidates: [
        {
          position: 0,
          interfaceMode: 'managed',
          harnessId: 'claude_code',
          modelId: 'claude-3-7-sonnet',
          modelEffort: 'low',
        },
      ],
    };

    const onSave = vi.fn((_input: RoleInput) => Promise.resolve());

    await act(async () => {
      root.render(<BuiltinRoleRouteEditor role={role} agents={agents} onSave={onSave} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const saveButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent === 'Save',
    );
    expect(saveButton).toBeDefined();

    await act(async () => {
      saveButton?.click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'builtin_planner',
        canDelegate: true,
        candidates: [
          {
            interfaceMode: 'managed',
            harnessId: 'claude_code',
            modelId: 'claude-3-7-sonnet',
            modelEffort: 'low',
          },
        ],
      }),
    );
  });

  it('RoleEditor saves custom role with configured modelEffort', async () => {
    const role: Role = {
      id: 'custom_reviewer',
      builtIn: false,
      slug: 'custom-reviewer',
      name: 'Custom Reviewer',
      summary: 'Reviews code.',
      instructions: 'Inspect changes.',
      mutationCapability: 'read_only',
      plannerCapability: false,
      skillId: null,
      candidates: [
        {
          position: 0,
          interfaceMode: 'managed',
          harnessId: 'codex',
          modelId: 'o3-mini',
          modelEffort: 'high',
        },
      ],
    };

    const onSave = vi.fn((_input: RoleInput) => Promise.resolve());
    const onDelete = vi.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        <RoleEditor
          role={role}
          agents={agents}
          skills={[]}
          isDraft={false}
          onSave={onSave}
          onDelete={onDelete}
        />,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const saveButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent === 'Save',
    );
    expect(saveButton).toBeDefined();

    await act(async () => {
      saveButton?.click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'custom_reviewer',
        candidates: [
          {
            interfaceMode: 'managed',
            harnessId: 'codex',
            modelId: 'o3-mini',
            modelEffort: 'high',
          },
        ],
      }),
    );
  });

  it('registers a leave guard that blocks navigation when role fields are dirty', async () => {
    let activeGuard = null as LeaveGuard | null;
    const role: Role = {
      id: 'custom_reviewer',
      builtIn: false,
      slug: 'custom-reviewer',
      name: 'Custom Reviewer',
      summary: 'Reviews code.',
      instructions: 'Inspect changes.',
      mutationCapability: 'read_only',
      plannerCapability: false,
      skillId: null,
      candidates: [{ position: 0, interfaceMode: 'managed', harnessId: 'codex', modelId: 'o3-mini', modelEffort: 'high' }],
    };

    await act(async () => {
      root.render(
        <NavigationGuardContext.Provider value={{ registerLeaveGuard: (guard) => { activeGuard = guard; }, confirmLeave: async () => true }}>
          <RoleEditor role={role} agents={agents} skills={[]} isDraft={false} onSave={vi.fn(async () => undefined)} onDelete={vi.fn(async () => undefined)} />
        </NavigationGuardContext.Provider>,
      );
    });

    expect(await activeGuard?.()).toBe('allow');

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(textarea, 'Updated unsaved instructions.');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(await activeGuard?.()).toBe('unsaved');
  });
});
