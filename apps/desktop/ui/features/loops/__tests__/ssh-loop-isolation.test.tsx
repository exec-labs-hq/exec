import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Repository } from '../../../entities/workspace/model/workspace.js';
import type { SshHostSummary } from '../../../platform/tauri/hosts.js';
import { LoopConfigurationForm } from '../components/LoopConfigurationForm.js';
import type { LoopView } from '../model/contracts.js';
import { draftFromLoop, emptyDraft, type LoopDraft } from '../model/loop-configuration.js';
import { decodeLoopRunSnapshot } from '../model/run-page-decode.js';
import { LoopDetailPage } from '../screens/LoopDetailPage.js';
import { LoopRunPage } from '../screens/LoopRunPage.js';

const REMOTE_HOST_ID = 'ssh_0123456789abcdef';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  listeners: new Map<string, Set<(payload?: unknown) => void>>(),
  hosts: [] as SshHostSummary[],
}));

vi.mock('../../../platform/tauri/client.js', () => ({
  invokeFinite: (cmd: string, args?: unknown) => mocks.invokeFinite(cmd, args),
}));

vi.mock('../../../platform/tauri/events.js', () => ({
  on: (name: string, handler: (payload?: unknown) => void) => {
    const set = mocks.listeners.get(name) ?? new Set();
    set.add(handler);
    mocks.listeners.set(name, set);
    return Promise.resolve(() => set.delete(handler));
  },
}));

vi.mock('../../hosts/public.js', () => ({
  RunOnSelector: ({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) => (
    <select aria-label="Run on" data-testid="run-on-selector" disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="local">This Mac</option>
      <option value="ssh_0123456789abcdef">Ubuntu GPU</option>
    </select>
  ),
  HostStatusBadge: ({ hostId }: { hostId: string }) => <span data-testid={`host-badge-${hostId}`}>{hostId}</span>,
  ConnectSshHostModal: () => null,
  RemoteFolderBrowserModal: () => null,
}));

vi.mock('../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ status: 'ready', items: [{ harnessId: 'codex', displayName: 'Codex', supportsLoops: true }] }),
  readLastChatAgent: () => null,
  formatHarnessName: (id: string) => id,
  AgentModelConfigRow: () => <div data-testid="agent-model-row" />,
}));

vi.mock('../../plans/public.js', () => ({
  planBoardList: vi.fn(async () => ({ projectName: 'Repo', items: [], truncated: false })),
  planLaneTitle: (lane: string) => lane,
}));

vi.mock('../../conversations/transcript/public.js', () => ({
  HarnessThreadView: () => <div data-testid="transcript" />,
  useCopyFeedback: () => ({ copied: false, copy: vi.fn() }),
}));

vi.mock('../../workspace/public.js', () => ({
  MarkdownPreview: ({ content }: { content: string }) => <p>{content}</p>,
}));

function makeHost(state: SshHostSummary['state'] = 'connected'): SshHostSummary {
  return {
    id: REMOTE_HOST_ID, label: 'Ubuntu GPU', hostname: '10.0.0.42', username: 'ubuntu', port: 22, authMethod: 'agent', state,
    capabilities: { sandboxAvailable: true, sandboxProfile: 'exec-sandbox-ubuntu24:v1', computerUseOptIn: false, computerUseReady: false, browserReady: true, studioReady: true, mediaReady: true },
  };
}
const projects: Repository[] = [
  { id: 'repo-local', name: 'LocalRepo', path: '/Users/dev/local', origin: 'local', baseBranch: 'main', color: '', createdAt: 1, updatedAt: 1 },
  { id: `${REMOTE_HOST_ID}__repo-remote`, name: 'RemoteRepo', path: `/__exec_ssh__/${REMOTE_HOST_ID}/home/ubuntu/remote`, origin: 'local', baseBranch: 'main', color: '', createdAt: 1, updatedAt: 1 },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.hosts = [makeHost('connected')];
  mocks.invokeFinite.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'ssh_hosts_list') return { revision: 1, hosts: mocks.hosts };
    if (cmd === 'get_local_hostname') return 'Studio-Mac';
    if (cmd === 'get_repository_harness_models') return { models: [] };
    if (cmd === 'loop_get') return { runs: { items: [], nextCursor: null } };
    if (cmd === 'ssh_host_invoke') {
      if (args?.operation === 'user_mcp_server_list') {
        return {
          revision: 1,
          servers: [{ id: 'srv-linear', name: 'Linear MCP', harnessId: 'codex', enabled: true, type: 'http', url: 'https://mcp.example/sse', envKeys: [], headerKeys: [] }],
        };
      }
      if (args?.operation === 'loop_mcp_grant_list') return [];
      if (args?.operation === 'loop_mcp_grant_upsert') return { id: 'grant-1' };
    }
    if (cmd === 'user_mcp_server_list') return { revision: 1, servers: [] };
    return {};
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  await act(async () => root.unmount());
  container.remove();
  mocks.listeners.clear();
  vi.clearAllMocks();
});

describe('SSH Loop ownership, isolation defaults, and offline recovery', () => {
  it('places Run on above Project, Agent, and Plan and defaults SSH hosts to Sandbox per run', async () => {
    let latestDraft: LoopDraft = { ...emptyDraft('repo-local', 'Keep GPU tests passing'), name: 'Nightly GPU' };
    const rerender = async () => {
      await act(async () => {
        root.render(
          <LoopConfigurationForm
            heading="New Loop"
            submitLabel="Create Loop"
            draft={latestDraft}
            projects={projects}
            busy={false}
            error={null}
            presentation="page"
            onChange={(next) => { latestDraft = next; }}
            onCancel={vi.fn()}
            onSubmit={vi.fn()}
          />,
        );
      });
    };
    await rerender();

    const html = container.innerHTML;
    expect(html.indexOf('data-testid="run-on-selector"')).toBeGreaterThan(-1);
    expect(html.indexOf('data-testid="run-on-selector"')).toBeLessThan(html.indexOf('LocalRepo'));
    expect(html.indexOf('LocalRepo')).toBeLessThan(html.indexOf('aria-label="Agent"'));
    expect(html.indexOf('aria-label="Agent"')).toBeLessThan(html.indexOf('aria-label="Plan"'));

    const selector = container.querySelector<HTMLSelectElement>('[data-testid="run-on-selector"]')!;
    await act(async () => {
      selector.value = REMOTE_HOST_ID;
      selector.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await rerender();

    expect(latestDraft.name).toBe('Nightly GPU');
    expect(latestDraft.projectId).toBe(`${REMOTE_HOST_ID}__repo-remote`);
    expect(latestDraft.settings?.isolationMode).toBe('sandbox_per_run');
    expect(latestDraft.settings?.sandboxProfile).toBe('exec-sandbox-ubuntu24:v1');
    expect(container.textContent).toContain('Custom MCP access');
    expect(container.textContent).toContain('off by default for automated Loops');
  });

  it('decodes isolationMode and sandbox checkpoint fields and renders them cleanly on LoopRunPage', async () => {
    const decoded = decodeLoopRunSnapshot({
      loop: {
        id: `${REMOTE_HOST_ID}__loop-1`, name: 'GPU check', goal: 'Verify kernels', schedulePaused: false,
        pauseSource: null, pauseReason: null, isolationMode: 'sandbox_per_run', sandboxProfile: 'exec-sandbox-ubuntu24:v1',
      },
      run: {
        id: `${REMOTE_HOST_ID}__run-1`, number: 3, pursuitId: `${REMOTE_HOST_ID}__pursuit-1`, phase: 'settled',
        outcome: 'succeeded', verdict: 'achieved', startedAtMs: 1000, endedAtMs: 2000, resumedBy: null,
        isolationMode: 'sandbox_per_run', sandboxProfile: 'exec-sandbox-ubuntu24:v1',
        sandboxExportState: 'exported', sandboxPatchPath: `/__exec_ssh__/${REMOTE_HOST_ID}/var/lib/exec/patches/run-1.patch`,
      },
      pause: null, events: [], workspace: null,
      resume: { allowed: false, refusal: 'not_paused', messageRequired: false },
      summary: 'All tests passed.', report: 'All tests passed.',
    });
    expect(decoded.run.isolationMode).toBe('sandbox_per_run');
    expect(decoded.run.sandboxExportState).toBe('exported');

    mocks.invokeFinite.mockImplementation(async (cmd: string) => {
      if (cmd === 'ssh_hosts_list') return { revision: 1, hosts: mocks.hosts };
      if (cmd === 'get_local_hostname') return 'Studio-Mac';
      if (cmd === 'loop_run_get') return decoded;
      return {};
    });

    await act(async () => {
      root.render(<LoopRunPage loopId={`${REMOTE_HOST_ID}__loop-1`} runId={`${REMOTE_HOST_ID}__run-1`} onBack={vi.fn()} onOpenRun={vi.fn()} onOpenWorkspace={vi.fn()} />);
    });

    expect(container.textContent).toContain('Sandbox per run');
    expect(container.textContent).toContain('Checkpoint preserved');
    expect(container.textContent).toContain('/var/lib/exec/patches/run-1.patch');
    expect(container.textContent).not.toContain('__exec_ssh__');
  });

  it('shows offline SSH host notice and disables live mutations while keeping settings visible', async () => {
    mocks.hosts = [makeHost('disconnected')];
    const remoteLoop: LoopView = {
      id: `${REMOTE_HOST_ID}__loop-9`, projectId: `${REMOTE_HOST_ID}__repo-remote`, projectName: 'RemoteRepo',
      name: 'Remote Sweep', goal: 'Keep remote build green.', state: 'enabled',
      schedule: { times: ['09:00'], weekdays: 127, timezone: 'UTC' }, timeLimitSeconds: 3600, nextDueAtMs: null, version: 1,
      settings: { harnessId: 'codex', modelId: null, effort: null, planPolicy: 'agent', deleteWorkspaceOnAchieved: true, isolationMode: 'sandbox_per_run' },
    };

    await act(async () => {
      root.render(<LoopDetailPage loop={remoteLoop} busy={false} onBack={vi.fn()} onEdit={vi.fn()} onTogglePause={vi.fn()} onDelete={vi.fn()} />);
    });

    expect(container.textContent).toContain("Can't reach Ubuntu GPU. The scheduled Loop may still run on the host.");
    const runNowBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Run now'))!;
    expect(runNowBtn.disabled).toBe(true);

    await act(async () => {
      root.render(
        <LoopConfigurationForm
          heading="Edit Loop" submitLabel="Save Loop" loopId={remoteLoop.id} draft={draftFromLoop(remoteLoop)}
          projects={projects} busy={false} error={null} editing presentation="page"
          onChange={vi.fn()} onCancel={vi.fn()} onSubmit={vi.fn()}
        />,
      );
    });

    expect(container.textContent).toContain("Can't reach Ubuntu GPU. The scheduled Loop may still run on the host.");
    const saveBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Save Loop'))!;
    expect(saveBtn.disabled).toBe(true);
  });
});
