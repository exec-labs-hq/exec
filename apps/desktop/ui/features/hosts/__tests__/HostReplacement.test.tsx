import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import type { SshHostSummary } from '../../../entities/ssh-host/public.js';
import { ConnectSshHostModal } from '../components/ConnectSshHostModal.js';

const mocks = vi.hoisted(() => ({ connect: vi.fn(), probe: vi.fn() }));
vi.mock('../../../platform/tauri/hosts.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  connectSshHost: mocks.connect,
  probeSshHost: mocks.probe,
  listSshConfigHosts: async () => ({ entries: [] }),
}));

test('a different runner stays unconnected until Replace host is separately confirmed', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.body.appendChild(document.createElement('div'));
  const root = createRoot(element);
  const saved: SshHostSummary = {
    id: 'ssh_0123456789abcdef', label: 'Dev VM', hostname: 'runner.example.test',
    username: 'ubuntu', port: 22, authMethod: 'agent', state: 'disconnected',
  };
  const replacement: SshHostSummary = { ...saved, id: 'ssh_fedcba9876543210', state: 'connected' };
  const onConnected = vi.fn();
  mocks.probe.mockResolvedValue({
    hostname: saved.hostname, resolvedHostname: saved.hostname, port: 22, username: saved.username,
    fingerprint: 'SHA256:fixture', algorithm: 'ED25519', knownHostStatus: 'known',
  });
  mocks.connect
    .mockRejectedValueOnce({ code: 'runner_identity_mismatch' })
    .mockResolvedValueOnce({ revision: 2, hosts: [replacement] });
  const action = (label: string, scope: ParentNode = document) => [...scope.querySelectorAll('button')]
    .find((button) => button.textContent === label)!;

  try {
    await act(async () => root.render(<ConnectSshHostModal open initialHost={saved} onClose={vi.fn()} onConnected={onConnected} />));
    await act(async () => action('Verify host').click());
    await act(async () => action('Connect host').click());
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.connect.mock.calls[0]?.[0]).not.toHaveProperty('replaceConfirmed');

    await act(async () => action('Replace host').click());
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    const confirm = document.querySelector('[role="alertdialog"]')!;
    await act(async () => action('Replace host', confirm).click());
    expect(mocks.connect).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: saved.id, replaceConfirmed: true }));
    expect(onConnected).toHaveBeenCalledWith(replacement);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
