import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import type * as SshHostModule from '../../../entities/ssh-host/public.js';
import type { SshHostSummary } from '../../../entities/ssh-host/public.js';
import { LocalHostSelector } from '../components/LocalHostSelector.js';
import { getSharedHomeHostId, resetSharedHomeHostId, setSharedHomeHostId } from '../model/home-host-selection.js';
import { useHomeEntryFlow, type UseHomeEntryFlowOptions } from '../hooks/useHomeEntryFlow.js';

const mockState = vi.hoisted(() => ({
  localHostname: 'Abduls-MacBook-Pro.local',
  hosts: [] as SshHostSummary[],
  catalogStatus: 'ready' as 'loading' | 'ready' | 'unavailable',
  lastConnectProps: null as {
    open: boolean;
    onClose: () => void;
    onConnected?: (host: SshHostSummary) => void;
  } | null,
}));
vi.mock('../../../entities/ssh-host/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SshHostModule>();
  return {
    ...actual,
    useSshHosts: () => ({
      localHostname: mockState.localHostname,
      hosts: mockState.hosts,
      options: [
        {
          id: actual.LOCAL_HOST_ID,
          label: 'This Mac',
          detail: mockState.localHostname,
          connected: true,
          isLocal: true,
          state: 'connected' as const,
        },
        ...mockState.hosts.map((host) => ({
          id: host.id,
          label: host.label || `${host.username}@${host.hostname}`,
          detail: `${host.username}@${host.hostname}`,
          connected: host.state === 'connected',
          isLocal: false,
          state: host.state,
          host,
        })),
      ],
      revision: 1,
      loading: mockState.catalogStatus === 'loading',
      catalogStatus: mockState.catalogStatus,
      refresh: vi.fn(async () => undefined),
      hostById: (id: string | null | undefined) =>
        mockState.hosts.find((item) => item.id === id) ?? null,
    }),
  };
});

vi.mock('../../hosts/public.js', () => ({
  ConnectSshHostModal: (props: {
    open: boolean;
    onClose: () => void;
    onConnected?: (host: SshHostSummary) => void;
  }) => {
    mockState.lastConnectProps = props;
    return props.open ? <div data-testid="connect-ssh-modal" /> : null;
  },
}));

afterEach(() => {
  mockState.hosts = [];
  mockState.catalogStatus = 'ready';
  mockState.lastConnectProps = null;
  resetSharedHomeHostId();
});

test('LocalHostSelector renders trigger with laptop icon and computer status', () => {
  const markup = renderToStaticMarkup(<LocalHostSelector />);
  expect(markup).toContain('aria-haspopup="dialog"');
  expect(markup).toContain('aria-label="Local computer: Abduls-MacBook-Pro.local"');
  expect(markup).toContain('bg-success');
  expect(markup).toContain('lucide-laptop-minimal');
});

test('LocalHostSelector renders live SSH hosts and Connect SSH host action when open', async () => {
  mockState.hosts = [
    {
      id: 'ssh_0123456789abcdef',
      label: 'GPU Box',
      hostname: 'gpu.internal',
      username: 'ubuntu',
      port: 22,
      authMethod: 'agent',
      state: 'connected',
    },
    {
      id: 'ssh_fedcba9876543210',
      label: 'Staging VM',
      hostname: 'staging.internal',
      username: 'deploy',
      port: 22,
      authMethod: 'ssh_config',
      state: 'disconnected',
    },
  ];
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LocalHostSelector defaultOpen />));
    const dialog = document.querySelector('[role="dialog"][aria-label="Run on"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Run on');
    expect(dialog?.textContent).toContain('This Mac');
    expect(dialog?.textContent).toContain('Abduls-MacBook-Pro.local');
    expect(dialog?.textContent).toContain('GPU Box');
    expect(dialog?.textContent).toContain('ubuntu@gpu.internal');
    expect(dialog?.textContent).toContain('Staging VM');
    expect(dialog?.textContent).toContain('Offline');
    expect(dialog?.textContent).toContain('Connect SSH host');
    expect(dialog?.textContent).not.toContain('Coming soon');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test('LocalHostSelector opens ConnectSshHostModal and auto-selects the newly connected host', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onSelectHost = vi.fn();
  const connectedHost: SshHostSummary = {
    id: 'ssh_1111222233334444',
    label: 'Build Server',
    hostname: 'build.example.com',
    username: 'dev',
    port: 22,
    authMethod: 'agent',
    state: 'connected',
  };

  try {
    await act(async () => {
      root.render(<LocalHostSelector defaultOpen onSelectHost={onSelectHost} />);
    });
    const connectButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Connect SSH host'),
    );
    expect(connectButton).toBeDefined();

    await act(async () => {
      connectButton!.click();
    });
    expect(container.querySelector('[data-testid="connect-ssh-modal"]')).not.toBeNull();

    await act(async () => {
      mockState.lastConnectProps?.onConnected?.(connectedHost);
    });
    expect(onSelectHost).toHaveBeenCalledWith(connectedHost.id);
    expect(getSharedHomeHostId()).toBe(connectedHost.id);

    mockState.hosts = [connectedHost];
    await act(async () => root.render(<LocalHostSelector defaultOpen onSelectHost={onSelectHost} />));
    expect(getSharedHomeHostId()).toBe(connectedHost.id);
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('SSH host: Build Server (Connected)');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});


test('a missing Home host stays selected through loading and failure and clears after a successful removal snapshot', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const remoteHostId = 'ssh_0123456789abcdef';
  const remoteRepositoryId = `${remoteHostId}__repo`;
  const input: UseHomeEntryFlowOptions = {
    repositories: [{ id: 'local-repo', name: 'Local' }, { id: remoteRepositoryId, name: 'Remote' }],
    selectedRepositoryId: remoteRepositoryId,
    selectedBotId: null,
    focusRequest: 0,
    homeAgent: { harnessId: null, modelId: null },
    homeTerminalAgent: null,
    homeWorkMode: 'plan',
    terminalAgents: [],
    setHomeAgent: vi.fn(),
    setHomeRepositoryId: vi.fn(),
    setHomeTerminalAgent: vi.fn(),
    setHomeWorkMode: vi.fn(),
    onStartTerminalAgentFlow: vi.fn(),
    onStartLoop: vi.fn(),
    onStartBotFlow: vi.fn(),
    onStartFreeFlow: vi.fn(),
  };
  let entry!: ReturnType<typeof useHomeEntryFlow>;
  function Probe() {
    entry = useHomeEntryFlow(input);
    return <LocalHostSelector />;
  }
  const trigger = () => container.querySelector('button')!;
  setSharedHomeHostId(remoteHostId);
  try {
    mockState.catalogStatus = 'loading';
    await act(async () => root.render(<Probe />));
    expect(trigger().getAttribute('aria-label')).toBe('SSH host (Loading)');
    expect(getSharedHomeHostId()).toBe(remoteHostId);

    mockState.catalogStatus = 'unavailable';
    await act(async () => root.render(<Probe />));
    expect(trigger().getAttribute('aria-label')).toBe('SSH host (Unavailable)');
    expect(getSharedHomeHostId()).toBe(remoteHostId);

    mockState.catalogStatus = 'ready';
    await act(async () => root.render(<Probe />));
    expect(getSharedHomeHostId()).toBe('local');
    expect(trigger().getAttribute('aria-label')).toBe('Local computer: Abduls-MacBook-Pro.local');
    expect(entry.options.map(option => option.id)).toEqual(['local-repo']);
    expect(entry.selectedRepositoryId).toBeNull();
    expect(input.setHomeRepositoryId).toHaveBeenLastCalledWith(null);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test('Home moves focus into the picker and restores its trigger on Escape', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LocalHostSelector />));
    const trigger = container.querySelector<HTMLButtonElement>('button')!;
    await act(async () => { trigger.focus(); trigger.click(); });
    await act(async () => { await new Promise(requestAnimationFrame); });
    const option = Array.from(document.querySelectorAll('button')).find(button => button.textContent?.includes('This Mac'));
    expect(option).toBeDefined();
    expect(document.activeElement).toBe(option);

    await act(async () => {
      option!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
