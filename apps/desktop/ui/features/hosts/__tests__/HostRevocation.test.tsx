import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import type { SshHostSummary } from '../../../entities/ssh-host/public.js';
import { HostRemoveDialog } from '../components/HostRemoveDialog.js';
import { hostStatePresentation } from '../model/presentation.js';

const mocks = vi.hoisted(() => ({ remove: vi.fn() }));
vi.mock('../../../platform/tauri/hosts.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  removeSshHost: mocks.remove,
}));

test('offline removal asks for revocation and local forget requires a separate confirmation', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.body.appendChild(document.createElement('div'));
  const root = createRoot(element);
  const host: SshHostSummary = {
    id: 'ssh_0123456789abcdef', label: 'Dev VM', hostname: 'runner.example.test',
    username: 'ubuntu', port: 22, authMethod: 'agent', state: 'disconnected', enrollmentId: 'enr-fixture',
  };
  const pending = { ...host, state: 'revoking' as const, revocationPendingAtMs: 1 };
  const onComplete = vi.fn();
  const onClose = vi.fn();
  const action = (label: string) => [...document.querySelectorAll('button')].find((button) => button.textContent === label)!;
  mocks.remove.mockResolvedValueOnce({ revision: 2, hosts: [pending] }).mockResolvedValueOnce({ revision: 3, hosts: [] });

  try {
    await act(async () => root.render(<HostRemoveDialog host={host} onClose={onClose} onComplete={onComplete} />));
    await act(async () => action('Remove host').click());
    expect(mocks.remove).toHaveBeenLastCalledWith(host.id, false);
    expect(hostStatePresentation(pending.state).label).toBe('Revoking...');

    await act(async () => root.render(<HostRemoveDialog host={pending} forgetLocally onClose={onClose} onComplete={onComplete} />));
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('runner keeps its current access');
    await act(async () => action('Forget locally anyway').click());
    expect(mocks.remove).toHaveBeenLastCalledWith(host.id, true);
    expect(onComplete).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
