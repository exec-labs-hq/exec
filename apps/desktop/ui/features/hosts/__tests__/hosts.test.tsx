import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SshHostSummary } from '../../../entities/ssh-host/public.js';
import {
  ConnectSshHostModal,
  HostStatusBadge,
  HostsSettingsPage,
  RunOnSelector,
} from '../public.js';
import {
  createInitialSshHostDraft,
  parseHostEndpointInput,
  prefillFromSshConfigEntry,
  validateSshHostDraft,
} from '../model/validation.js';

const hostsApi = vi.hoisted(() => ({
  list: vi.fn(),
  configList: vi.fn(),
  probe: vi.fn(),
  connect: vi.fn(),
  update: vi.fn(),
  disconnect: vi.fn(),
  remove: vi.fn(),
  onChanged: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock('../../../platform/tauri/app.js', () => ({
  getLocalHostname: () => Promise.resolve('Studio-Mac'),
}));

vi.mock('../../../platform/tauri/events.js', () => ({
  on: () => Promise.resolve(() => {}),
}));

vi.mock('../../../platform/tauri/hosts.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listSshHosts: hostsApi.list,
  listSshConfigHosts: hostsApi.configList,
  probeSshHost: hostsApi.probe,
  connectSshHost: hostsApi.connect,
  updateSshHost: hostsApi.update,
  disconnectSshHost: hostsApi.disconnect,
  removeSshHost: hostsApi.remove,
  onSshHostsChanged: hostsApi.onChanged,
}));

const onlineHost: SshHostSummary = {
  id: 'ssh_0123456789abcdef',
  label: 'Dev VM',
  hostname: 'dev.example.net',
  username: 'ubuntu',
  port: 22,
  authMethod: 'agent',
  fingerprint: 'SHA256:test-online-key',
  fingerprintAlgorithm: 'ED25519',
  state: 'connected',
  capabilities: {
    sandboxAvailable: true,
    sandboxProfile: 'bwrap',
    computerUseOptIn: false,
    computerUseReady: true,
    browserReady: true,
    studioReady: false,
    mediaReady: true,
  },
};

const offlineHost: SshHostSummary = {
  id: 'ssh_fedcba9876543210',
  label: 'Lab Server',
  hostname: 'lab.example.net',
  username: 'ops',
  port: 2222,
  authMethod: 'identity_file',
  identityFile: '~/.ssh/id_ed25519',
  state: 'disconnected',
  statusMessage: 'Connection closed by remote host.',
};

let container: HTMLDivElement;
let root: Root;

const settle = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  hostsApi.list.mockResolvedValue({ revision: 3, hosts: [onlineHost, offlineHost] });
  hostsApi.configList.mockResolvedValue({ entries: [] });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('SSH host validation and config prefill', () => {
  test('refuses leading dash SSH option injection in host, user, alias, and identity file', () => {
    const base = {
      ...createInitialSshHostDraft(),
      hostname: 'dev.example.net',
      username: 'ubuntu',
    };
    expect(validateSshHostDraft({ ...base, hostname: '-oProxyCommand=sh' }).ok).toBe(false);
    expect(validateSshHostDraft({ ...base, username: '-oProxyCommand=sh' }).ok).toBe(false);
    expect(
      validateSshHostDraft({
        ...base,
        mode: 'ssh_config',
        sshConfigAlias: '-oLocalCommand=id',
      }).ok,
    ).toBe(false);
    expect(
      validateSshHostDraft({
        ...base,
        authMethod: 'identity_file',
        identityFile: '-oPermitLocalCommand=yes',
      }).ok,
    ).toBe(false);
  });

  test('enforces port bounds 1..65535 and ~/.ssh/ identity file containment', () => {
    const base = {
      ...createInitialSshHostDraft(),
      hostname: 'dev.example.net',
      username: 'ubuntu',
    };
    expect(validateSshHostDraft({ ...base, port: '0' }).ok).toBe(false);
    expect(validateSshHostDraft({ ...base, port: '65536' }).ok).toBe(false);
    expect(validateSshHostDraft({ ...base, port: '22abc' }).ok).toBe(false);
    expect(validateSshHostDraft({ ...base, port: '2222' })).toMatchObject({
      ok: true,
      value: { port: 2222 },
    });
    expect(
      validateSshHostDraft({ ...base, authMethod: 'identity_file', identityFile: '/etc/passwd' }).ok,
    ).toBe(false);
    expect(
      validateSshHostDraft({ ...base, authMethod: 'identity_file', identityFile: '~/.ssh/../keys' }).ok,
    ).toBe(false);
    expect(
      validateSshHostDraft({ ...base, authMethod: 'identity_file', identityFile: '~/.ssh/id_ed25519' }).ok,
    ).toBe(true);
  });

  test('prefills draft from ~/.ssh/config entry and parses compact endpoints', () => {
    const prefilled = prefillFromSshConfigEntry({
      alias: 'prod-gpu',
      hostname: '10.0.4.12',
      username: 'ml',
      port: 2202,
      identityFile: '~/.ssh/prod_ed25519',
    });
    expect(prefilled).toEqual({
      mode: 'ssh_config',
      sshConfigAlias: 'prod-gpu',
      label: 'prod-gpu',
      hostname: '10.0.4.12',
      username: 'ml',
      port: '2202',
      authMethod: 'ssh_config',
      identityFile: '~/.ssh/prod_ed25519',
    });
    expect(parseHostEndpointInput('ubuntu@[2001:db8::1]:2222')).toEqual({
      username: 'ubuntu',
      hostname: '2001:db8::1',
      port: '2222',
    });
  });
});

describe('HostStatusBadge, RunOnSelector, and HostsSettingsPage', () => {
  test('selects the connected endpoint when saved hosts share a fingerprint and SSH user', async () => {
    const connectedHost: SshHostSummary = {
      ...onlineHost,
      id: 'ssh_abcdef0123456789',
      port: 2222,
    };
    hostsApi.probe.mockResolvedValue({
      hostname: connectedHost.hostname,
      username: connectedHost.username,
      port: connectedHost.port,
      fingerprint: connectedHost.fingerprint,
      algorithm: 'ED25519',
      knownHostStatus: 'unknown',
    });
    hostsApi.connect.mockResolvedValue({ revision: 4, hosts: [onlineHost, connectedHost, offlineHost] });

    const onConnected = vi.fn();
    await act(async () => root.render(<ConnectSshHostModal open onClose={vi.fn()} onConnected={onConnected} />));
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const [id, value] of [
      ['ssh-host-address', connectedHost.hostname],
      ['ssh-host-user', connectedHost.username],
      ['ssh-host-port', String(connectedHost.port)],
    ] as const) {
      const input = document.getElementById(id) as HTMLInputElement;
      await act(async () => {
        setValue.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    const button = (label: string) => Array.from(document.querySelectorAll('button'))
      .find((item) => item.textContent === label)!;
    await act(async () => button('Verify host').click());
    await act(async () => button('Connect host').click());
    expect(onConnected).toHaveBeenCalledWith(connectedHost);
  });

  test('HostStatusBadge renders nothing for local by default and shows online/offline SSH states', async () => {
    await act(async () => root.render(<HostStatusBadge hostId="local" />));
    await settle();
    expect(container.textContent).toBe('');

    await act(async () => root.render(<HostStatusBadge hostId={onlineHost.id} />));
    await settle();
    expect(container.textContent).toBe('Dev VM');

    await act(async () => root.render(<HostStatusBadge hostId={`${offlineHost.id}__thread_9`} />));
    await settle();
    expect(container.textContent).toBe('Lab Server - Offline');
  });

  test('RunOnSelector lists This Mac, saved SSH hosts, and Connect SSH host option', async () => {
    const onChange = vi.fn();
    await act(async () => root.render(<RunOnSelector value="local" onChange={onChange} label="Run on" />));
    await settle();

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    expect(trigger.textContent).toContain('This Mac');
    expect(trigger.textContent).toContain('Studio-Mac');

    await act(async () => trigger.click());
    const listbox = container.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(listbox.textContent).toContain('Dev VM');
    expect(listbox.textContent).toContain('Connected');
    expect(listbox.textContent).toContain('Lab Server');
    expect(listbox.textContent).toContain('Offline');
    expect(listbox.textContent).toContain('Connect SSH host...');

    const devOption = Array.from(listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
      (btn) => btn.textContent?.includes('Dev VM'),
    )!;
    await act(async () => devOption.click());
    expect(onChange).toHaveBeenCalledWith(onlineHost.id);
  });

  test('HostsSettingsPage renders This Mac, connected and offline SSH hosts, and Manage drawer', async () => {
    await act(async () => root.render(<HostsSettingsPage />));
    await settle();

    expect(container.querySelector('#settings-section-heading')?.textContent).toBe('Hosts');
    expect(container.textContent).toContain('Studio-Mac');
    expect(container.textContent).toContain('Ready');
    expect(container.textContent).toContain('Dev VM');
    expect(container.textContent).toContain('ubuntu@dev.example.net');
    expect(container.textContent).toContain('Lab Server');
    expect(container.textContent).toContain('ops@lab.example.net:2222');
    expect(container.textContent).toContain('Reconnect');

    const manageButtons = Array.from(container.querySelectorAll('button')).filter(
      (btn) => btn.textContent === 'Manage',
    );
    expect(manageButtons).toHaveLength(2);
    await act(async () => manageButtons[0]!.click());

    const drawer = container.querySelector('[role="dialog"][aria-label="Manage Dev VM"]')!;
    expect(drawer).not.toBeNull();
    expect(drawer.textContent).toContain('Linux computer use');
    expect(drawer.textContent).toContain('Disconnect');
    expect(drawer.textContent).toContain('Remove host');
  });
});
