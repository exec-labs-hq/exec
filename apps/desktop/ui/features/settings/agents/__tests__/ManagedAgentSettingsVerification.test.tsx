import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { ManagedAgentSettingsDetail } from '../components/ManagedAgentSettingsDetail.js';
import { useManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';

const mocks = vi.hoisted(() => ({
  getHarnessInventory: vi.fn(),
  setHarnessEnabled: vi.fn(),
  setHarnessExecutablePath: vi.fn(),
  openHarnessConfiguration: vi.fn(),
  setHarnessApiKey: vi.fn(),
  startHarnessSignIn: vi.fn(),
  verifyHarnessConnection: vi.fn(),
}));

vi.mock('../../../../platform/tauri/harness/catalog.js', () => ({
  getHarnessInventory: mocks.getHarnessInventory,
}));

vi.mock('../../../../platform/tauri/harness/configuration.js', () => ({
  setHarnessEnabled: mocks.setHarnessEnabled,
  setHarnessExecutablePath: mocks.setHarnessExecutablePath,
  openHarnessConfiguration: mocks.openHarnessConfiguration,
  setHarnessApiKey: mocks.setHarnessApiKey,
  startHarnessSignIn: mocks.startHarnessSignIn,
  verifyHarnessConnection: mocks.verifyHarnessConnection,
}));

vi.mock('../../../agents/public.js', () => ({
  HarnessIcon: () => <span data-testid="harness-icon" />,
  resetReadyHarnesses: vi.fn(),
}));

function makeAgent(overrides: Partial<HarnessInventoryItem> = {}): HarnessInventoryItem {
  return {
    harnessId: 'kimi_code',
    displayName: 'Kimi Code',
    tier: 'A',
    enabled: false,
    detected: true,
    version: '2.3.1',
    readiness: 'ready',
    capabilities: {
      authentication: 'native_cli',
      modelSelection: 'new_session',
      commandDiscovery: 'dynamic',
      approvals: 'native_interactive',
      questions: false,
      interrupt: true,
      persistentSessions: true,
      pluginsOrExtensions: true,
      executableCommands: true,
      terminalAssistantContract: 'required',
      nativeReconciliation: 'full',
    },
    configuration: [
      {
        id: 'executable_path',
        title: 'Kimi Code command line tool',
        kind: 'executable_path',
        satisfied: true,
        detail: 'Version 2.3.1',
      },
      {
        id: 'sign_in',
        title: 'Kimi Code account',
        kind: 'sign_in',
        satisfied: true,
        detail: 'Kimi Code configuration found on this Mac.',
      },
    ],
    adapterVersion: 'kimi-acp-v2',
    models: [],
    ...overrides,
  };
}

function HarnessDetailHost({ initialId }: { initialId: string }): React.JSX.Element | null {
  const state = useManagedAgentSettings();
  const { inventory, selectAgent, selected } = state;
  useEffect(() => {
    if (!selected && inventory.length > 0) {
      selectAgent(initialId);
    }
  }, [initialId, inventory.length, selectAgent, selected]);
  return selected ? <ManagedAgentSettingsDetail agent={selected} state={state} /> : null;
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!button) {
    throw new Error(`Button "${label}" not found in: ${container.textContent ?? ''}`);
  }
  return button;
}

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

describe('Settings > Agents live ping, sign-in, and plain-English error UX', () => {
  it('blocks enabling when live ping detects a billing or card issue and shows clear human guidance', async () => {
    const agent = makeAgent({ enabled: false });
    mocks.getHarnessInventory.mockResolvedValue({ op: 'inventory.refresh', items: [agent] });
    mocks.verifyHarnessConnection.mockResolvedValue({
      check: {
        harnessId: 'kimi_code',
        status: 'billing_required',
        ok: false,
        headline: 'Billing or plan needs attention',
        message:
          "Kimi Code couldn't run a test request because your active plan, credits, or payment method needs attention. Update your billing or subscription in your Kimi Code account, then try again.",
        suggestedAction: 'billing',
        latencyMs: 340,
        checkedAtMs: Date.now(),
      },
      inventory: { op: 'inventory.refresh', items: [agent] },
    });

    await act(async () => {
      root.render(<HarnessDetailHost initialId="kimi_code" />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(findButton(host, 'Sign in again')).toBeTruthy();

    await act(async () => {
      findButton(host, 'Enable').click();
    });

    expect(mocks.verifyHarnessConnection).toHaveBeenCalledWith('kimi_code', false);
    expect(mocks.setHarnessEnabled).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Billing or plan needs attention');
    expect(host.textContent).toContain('Billing issue');
    expect(host.textContent).toContain('payment method needs attention');
    expect(findButton(host, 'Enable')).toBeTruthy();
  });

  it('launches sign-in from Settings and enables cleanly once live ping succeeds', async () => {
    const disabledAgent = makeAgent({
      harnessId: 'claude_code',
      displayName: 'Claude Code',
      readiness: 'needs_sign_in',
      configuration: [
        {
          id: 'sign_in',
          title: 'Claude account',
          kind: 'sign_in',
          satisfied: false,
          detail: 'Sign in to Claude Code or add an API key below.',
        },
      ],
    });
    const enabledAgent = { ...disabledAgent, enabled: true, readiness: 'ready' as const };
    mocks.getHarnessInventory.mockResolvedValue({
      op: 'inventory.refresh',
      items: [disabledAgent],
    });
    mocks.startHarnessSignIn.mockResolvedValue(undefined);
    mocks.setHarnessEnabled.mockResolvedValue({ op: 'inventory.refresh', items: [enabledAgent] });
    mocks.verifyHarnessConnection.mockResolvedValue({
      check: {
        harnessId: 'claude_code',
        status: 'ready',
        ok: true,
        headline: 'Connected and ready',
        message: 'Claude Code answered a live test request and is ready to handle coding tasks.',
        modelUsed: 'Claude Sonnet 4.6',
        latencyMs: 820,
        checkedAtMs: Date.now(),
      },
      inventory: { op: 'inventory.refresh', items: [disabledAgent] },
    });

    await act(async () => {
      root.render(<HarnessDetailHost initialId="claude_code" />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      findButton(host, 'Sign in').click();
    });
    expect(mocks.startHarnessSignIn).toHaveBeenCalledWith('claude_code', 'sign_in');
    expect(host.textContent).toContain('Finish signing in to Claude Code');

    await act(async () => {
      findButton(host, 'Verify & Enable').click();
    });

    expect(mocks.verifyHarnessConnection).toHaveBeenCalledWith('claude_code', false);
    expect(mocks.setHarnessEnabled).toHaveBeenCalledWith('claude_code', true);
    expect(host.textContent).toContain('Connected and ready');
    expect(host.textContent).toContain('Claude Sonnet 4.6 - 820 ms');
    expect(findButton(host, 'Disable')).toBeTruthy();
  });

  it('replaces the awaiting sign-in card with the diagnostic result when Verify & Enable fails or when Cancel is clicked', async () => {
    const ompAgent = makeAgent({
      harnessId: 'omp',
      displayName: 'OMP',
      version: '18.18.6',
      readiness: 'ready',
    });
    mocks.getHarnessInventory.mockResolvedValue({
      op: 'inventory.refresh',
      items: [ompAgent],
    });
    mocks.startHarnessSignIn.mockResolvedValue(undefined);
    mocks.verifyHarnessConnection.mockResolvedValue({
      check: {
        harnessId: 'omp',
        status: 'sign_in_required',
        ok: false,
        headline: 'Sign in to OMP to continue',
        message: 'Your OMP session is not signed in yet.',
        suggestedAction: 'sign_in',
        latencyMs: 410,
        checkedAtMs: Date.now(),
      },
      inventory: { op: 'inventory.refresh', items: [ompAgent] },
    });

    await act(async () => {
      root.render(<HarnessDetailHost initialId="omp" />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      findButton(host, 'Sign in again').click();
    });
    expect(host.textContent).toContain('Finish signing in to OMP');

    await act(async () => {
      findButton(host, 'Verify & Enable').click();
    });
    expect(host.textContent).not.toContain('Finish signing in to OMP');
    expect(host.textContent).toContain('Sign in to OMP to continue');

    let resolveSignIn: (() => void) | null = null;
    mocks.startHarnessSignIn.mockClear();
    mocks.startHarnessSignIn.mockImplementation(
      () => new Promise<void>((resolve) => {
        resolveSignIn = resolve;
      }),
    );
    await act(async () => {
      const signInBtn = findButton(host, 'Sign in');
      signInBtn.click();
      signInBtn.click();
    });
    expect(mocks.startHarnessSignIn).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveSignIn?.();
      await Promise.resolve();
    });
    expect(host.textContent).toContain('Finish signing in to OMP');

    await act(async () => {
      findButton(host, 'Cancel').click();
    });
    expect(host.textContent).not.toContain('Finish signing in to OMP');
  });
});
