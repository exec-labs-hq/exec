import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  listen: vi.fn(),
}));

vi.mock('../../../platform/tauri/client.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  invokeFinite: mocks.invokeFinite,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ label: 'main' }) }));

import { setOssModeForTests } from '../../../platform/oss/oss-mode.js';
import {
  ossProvidersSave,
  resetOssProvidersPreviewForTests,
  type OssProvidersStatus,
} from '../../../platform/oss/oss-providers.js';
import type { MemoryOverview } from '../model/types.js';
import { useMemoryOverview, type UseMemoryOverviewResult } from '../runtime/useMemoryOverview.js';
import { MemoryPage } from '../screens/MemoryPage.js';

const UNCONFIGURED_STATUS: OssProvidersStatus = {
  ossMode: true,
  gemini: { configured: true, maskedHint: '****7f9a', source: 'env' },
  openrouter: { configured: false, maskedHint: null, source: 'none' },
};

const CONFIGURED_STATUS: OssProvidersStatus = {
  ossMode: true,
  gemini: { configured: true, maskedHint: '****7f9a', source: 'env' },
  openrouter: { configured: true, maskedHint: '****9911', source: 'saved' },
};

const MOCK_OVERVIEW: MemoryOverview = {
  health: 'ready',
  pending_candidate_count: 2,
  total_stored_bytes: 2048,
  active_memory_count: 4,
  total_trajectory_count: 8,
  sync_state: {
    is_syncing: false,
    active_sources_count: 0,
    queued_sources_count: 0,
    completed_sources_count: 3,
    failed_sources_count: 0,
    sources: [],
  },
};

function mockConfiguredMemoryBackend(providerStatus: OssProvidersStatus = CONFIGURED_STATUS): void {
  mocks.invokeFinite.mockImplementation(async (command: string) => {
    switch (command) {
      case 'oss_providers_get':
        return providerStatus;
      case 'oss_providers_save':
        return CONFIGURED_STATUS;
      case 'memory_overview':
        return MOCK_OVERVIEW;
      case 'memory_project_list':
        return [];
      case 'list_ssh_hosts':
        return { revision: 1, hosts: [] };
      case 'memory_candidate_list':
        return { candidates: [], next_cursor: null };
      case 'memory_source_list':
        return [];
      case 'memory_list':
        return {
          memories: [],
          next_cursor: null,
          counts: { active: 0, archived: 0 },
        };
      default:
        throw new Error(`Unexpected IPC command: ${command}`);
    }
  });
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  setOssModeForTests(null);
  resetOssProvidersPreviewForTests();
  mocks.invokeFinite.mockReset();
  mocks.listen.mockReset();
  mocks.listen.mockResolvedValue(() => undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  setOssModeForTests(null);
});


/** Every aria-labelledby on the page must point at an element that is really rendered. */
function expectLabelTargetsToResolve(scope: ParentNode): void {
  for (const element of scope.querySelectorAll('[aria-labelledby]')) {
    for (const id of element.getAttribute('aria-labelledby')!.split(/\s+/)) {
      expect(scope.querySelector(`[id="${id}"]`), `aria-labelledby="${id}" has no target`).not.toBeNull();
    }
  }
}

describe('Memory OSS unconfigured state and operation stop', () => {
  it('renders loading skeleton while oss_providers_get is pending without invoking any memory IPC', async () => {
    setOssModeForTests(true);
    const { promise, resolve: resolveProviders } = Promise.withResolvers<OssProvidersStatus>();
    mocks.invokeFinite.mockImplementation((command: string) => {
      if (command === 'oss_providers_get') {
        return promise;
      }
      throw new Error(`Unexpected IPC command while loading: ${command}`);
    });

    await act(async () => {
      root.render(<MemoryPage route="memory" onNavigate={vi.fn()} />);
    });

    expect(host.querySelector('[role="status"]')).not.toBeNull();
    expectLabelTargetsToResolve(host);
    expect(host.textContent).not.toContain('Memory has not been configured');
    expect(mocks.invokeFinite.mock.calls.map(([cmd]) => cmd)).toEqual(['oss_providers_get']);

    await act(async () => {
      resolveProviders(UNCONFIGURED_STATUS);
    });

    expect(host.textContent).toContain('Memory has not been configured');
    expectLabelTargetsToResolve(host);
    expect(mocks.invokeFinite.mock.calls.map(([cmd]) => cmd)).toEqual(['oss_providers_get']);
  });

  it('stops all MemoryPage and useMemoryOverview IPC calls when OpenRouter is unconfigured and navigates to settings', async () => {
    setOssModeForTests(true);
    mockConfiguredMemoryBackend(UNCONFIGURED_STATUS);
    const onNavigate = vi.fn();
    let overviewState: UseMemoryOverviewResult | null = null;

    function SidebarAndMemoryProbe(): React.JSX.Element {
      overviewState = useMemoryOverview();
      return <MemoryPage route="memory" onNavigate={onNavigate} />;
    }

    await act(async () => {
      root.render(<SidebarAndMemoryProbe />);
    });

    expect(host.textContent).toContain('Memory has not been configured');
    expect(host.textContent).toContain('Not configured');
    expect(host.textContent).toContain('Background session curation');
    expect(host.textContent).toContain('Agent history sync & intake');
    expect(host.textContent).toContain('OPENROUTER_API_KEY');

    const stoppedBadges = Array.from(host.querySelectorAll('li')).filter((item) =>
      item.textContent?.includes('Stopped'),
    );
    expect(stoppedBadges).toHaveLength(2);

    expect(overviewState).toMatchObject({
      overview: null,
      loading: false,
      error: null,
      isDegraded: false,
    });

    await act(async () => {
      await overviewState!.refresh();
    });

    const invokedCommands = mocks.invokeFinite.mock.calls.map(([cmd]) => cmd as string);
    expect(invokedCommands.every((cmd) => cmd === 'oss_providers_get')).toBe(true);
    expect(invokedCommands).not.toContain('memory_project_list');
    expect(invokedCommands).not.toContain('memory_candidate_list');
    expect(invokedCommands).not.toContain('memory_source_list');
    expect(invokedCommands).not.toContain('memory_overview');
    expect(invokedCommands).not.toContain('memory_list');

    const configureButton = Array.from(host.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Configure in Settings'),
    );
    expect(configureButton).toBeDefined();
    await act(async () => {
      configureButton?.click();
    });
    expect(onNavigate).toHaveBeenCalledWith('settings');
  });

  it('transitions live between unconfigured and ConfiguredMemoryPage on ossProvidersSave and oss:providers_changed', async () => {
    setOssModeForTests(true);
    const providerListeners: Array<(event: { payload: OssProvidersStatus }) => void> = [];
    mocks.listen.mockImplementation((event: string, cb: (event: { payload: OssProvidersStatus }) => void) => {
      if (event === 'oss:providers_changed') {
        providerListeners.push(cb);
      }
      return Promise.resolve(() => undefined);
    });
    mockConfiguredMemoryBackend(UNCONFIGURED_STATUS);

    let overviewState: UseMemoryOverviewResult | null = null;
    function LiveTransitionProbe(): React.JSX.Element {
      overviewState = useMemoryOverview();
      return <MemoryPage route="memory" onNavigate={vi.fn()} />;
    }

    await act(async () => {
      root.render(<LiveTransitionProbe />);
    });

    expect(host.textContent).toContain('Memory has not been configured');
    expect(overviewState!.overview).toBeNull();

    await act(async () => {
      await ossProvidersSave({ openrouterApiKey: 'sk-or-v1-test9911' });
    });

    expect(host.textContent).not.toContain('Memory has not been configured');
    expect(host.querySelector('[role="tabpanel"]')).not.toBeNull();
    expect(overviewState!.overview).toEqual(MOCK_OVERVIEW);

    const invokedAfterSave = mocks.invokeFinite.mock.calls.map(([cmd]) => cmd as string);
    expect(invokedAfterSave).toContain('memory_overview');
    expect(invokedAfterSave).toContain('memory_project_list');
    expect(invokedAfterSave).toContain('memory_candidate_list');
    expect(invokedAfterSave).toContain('memory_source_list');

    await act(async () => {
      for (const listener of providerListeners) {
        listener({ payload: UNCONFIGURED_STATUS });
      }
    });

    expect(host.textContent).toContain('Memory has not been configured');
    expect(host.querySelector('[role="tabpanel"]')).toBeNull();
    expect(overviewState!.overview).toBeNull();
  });

  it('mounts ConfiguredMemoryPage and fetches overview in Commercial mode with zero oss_providers_get calls', async () => {
    setOssModeForTests(false);
    mockConfiguredMemoryBackend();

    let overviewState: UseMemoryOverviewResult | null = null;
    function CommercialProbe(): React.JSX.Element {
      overviewState = useMemoryOverview();
      return <MemoryPage route="memory" onNavigate={vi.fn()} />;
    }

    await act(async () => {
      root.render(<CommercialProbe />);
    });

    expect(host.textContent).not.toContain('Memory has not been configured');
    expect(host.querySelector('[role="tabpanel"]')).not.toBeNull();
    expect(overviewState!.overview).toEqual(MOCK_OVERVIEW);

    const invokedCommands = mocks.invokeFinite.mock.calls.map(([cmd]) => cmd as string);
    expect(invokedCommands).not.toContain('oss_providers_get');
    expect(invokedCommands).toContain('memory_overview');
    expect(invokedCommands).toContain('memory_project_list');

    const listenedEvents = mocks.listen.mock.calls.map(([event]) => event as string);
    expect(listenedEvents).not.toContain('oss:providers_changed');
  });
});
