import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import type { SshHostSummary } from '../../../entities/ssh-host/public.js';
import { HostManageDrawer } from '../components/HostManageDrawer.js';

const mocks = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('../../../platform/tauri/hosts.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  updateSshHost: mocks.update,
}));

test('an offline revocation is shown as pending until the runner confirms it', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const host: SshHostSummary = {
    id: 'ssh_0123456789abcdef', label: 'Dev VM', hostname: 'runner.example.test',
    username: 'ubuntu', port: 22, authMethod: 'agent', state: 'disconnected',
    capabilities: {
      sandboxAvailable: true, computerUseConsentConfirmed: true, computerUseOptIn: true,
      computerUseReady: true, browserReady: false, studioReady: false, mediaReady: false,
    },
  };
  const render = (current: SshHostSummary, revision: number) => root.render(
    <HostManageDrawer host={current} revision={revision} onClose={vi.fn()} onUpdated={vi.fn()}
      onVerifyReconnect={vi.fn()} onRequestRemove={vi.fn()} />,
  );
  const toggle = () => container.querySelector<HTMLInputElement>('input[role="switch"]')!;
  mocks.update.mockResolvedValue({ revision: 2, hosts: [{ ...host, pendingConsentRevoke: true }] });

  try {
    await act(async () => render(host, 1));
    expect(toggle().checked).toBe(true);
    await act(async () => toggle().click());
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
      hostId: host.id, expectedRevision: 1, computerUseOptIn: false,
    });

    await act(async () => render({ ...host, pendingConsentRevoke: true }, 2));
    expect(container.textContent).toContain('Revocation pending.');
    expect(toggle().checked).toBe(true);

    await act(async () => render({
      ...host, state: 'connected', capabilities: { ...host.capabilities!, computerUseOptIn: false },
    }, 3));
    expect(container.textContent).not.toContain('Revocation pending.');
    expect(toggle().checked).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
