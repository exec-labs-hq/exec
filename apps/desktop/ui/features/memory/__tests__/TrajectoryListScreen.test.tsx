import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrajectoryListScreen } from '../screens/TrajectoryListScreen.js';

const mocks = vi.hoisted(() => ({
  listTrajectories: vi.fn(),
  getChatProcessing: vi.fn(),
  processTrajectory: vi.fn(),
  skipTrajectory: vi.fn(),
}));

vi.mock('../api/client.js', () => mocks);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of Object.values(mocks)) mock.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('TrajectoryListScreen', () => {
  it('places the project selector inside the Trajectories tab controls', async () => {
    mocks.listTrajectories.mockResolvedValue({ trajectories: [], next_cursor: null });
    await act(async () => {
      root.render(<TrajectoryListScreen
        activeProjectId={null}
        projectSelector={<button type="button" aria-label="Select a trajectory project">All projects</button>}
        onOpenTrajectory={vi.fn()}
      />);
    });

    const selector = host.querySelector('[aria-label="Select a trajectory project"]');
    const agentFilter = host.querySelector('button[aria-label^="Filter by agent"]');
    expect(selector).not.toBeNull();
    expect(agentFilter).not.toBeNull();
    expect(selector?.parentElement).toBe(agentFilter?.parentElement?.parentElement);
  });

  it('shows a retryable error rather than an empty state when loading fails', async () => {
    mocks.listTrajectories.mockRejectedValueOnce(new Error('connection failed'));
    await act(async () => {
      root.render(<TrajectoryListScreen activeProjectId="p1" onOpenTrajectory={vi.fn()} />);
    });
    expect(document.body.textContent).toContain('Memory is unavailable right now.');
    expect(host.textContent).toContain('Trajectories unavailable');
    expect(host.textContent).not.toContain('No trajectories recorded yet');
    expect(Array.from(host.querySelectorAll('button')).some((button) => button.textContent === 'Try again')).toBe(true);
  });

  it('renders filters, search input, and trajectory rows', async () => {
    mocks.listTrajectories.mockResolvedValueOnce({
      trajectories: [
        {
          id: 't1',
          harness_id: 'codex',
          native_session_id: 'session-123',
          project_id: 'p1',
          started_at: Date.now() - 10000,
          ended_at: Date.now(),
          outcome: 'success',
          coverage: 'complete',
          title: 'Fix package installation',
          visible_event_count: 42,
          judgement: {
            triage: {
              triage: { outcome: 'succeeded', reusable: 0.8, evidence: 0.8 },
              answers: { answers: { outcome: { confidence: 0.9 } } },
            },
          },
        },
      ],
      next_cursor: null,
    });
    const onOpen = vi.fn();

    await act(async () => {
      root.render(
        <TrajectoryListScreen
          activeProjectId="p1"
          onOpenTrajectory={onOpen}
        />,
      );
    });

    // Let state settle
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(host.querySelector('input[type="search"]')).not.toBeNull();
    expect(host.querySelectorAll('button[aria-label^="Filter by agent"]').length).toBe(1);
    expect(host.textContent).toContain('Fix package installation');
    expect(host.textContent).toContain('42 events');
    expect(host.textContent).toContain('Succeeded');
    expect(host.textContent).toContain('Worth reviewing');

    // Click the trajectory row
    const rowButton = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Fix package installation');
    await act(async () => {
      rowButton?.click();
    });
    expect(onOpen).toHaveBeenCalledWith('t1');
  });

  it('does not expose global synchronization controls', async () => {
    mocks.listTrajectories.mockResolvedValueOnce({
      trajectories: [],
      next_cursor: null,
    });
    await act(async () => {
      root.render(
        <TrajectoryListScreen
          activeProjectId="p1"
          onOpenTrajectory={vi.fn()}
        />,
      );
    });

    expect(host.textContent).not.toContain('Sync now');
    expect(host.textContent).not.toContain('Syncing agent sessions');
  });

  it('renders skeleton loader while loading without initial trajectories', async () => {
    mocks.listTrajectories.mockReturnValueOnce(new Promise(() => {}));

    await act(async () => {
      root.render(
        <TrajectoryListScreen
          activeProjectId="p1"
          onOpenTrajectory={vi.fn()}
        />,
      );
    });

    const skeleton = host.querySelector('[role="status"]');
    expect(skeleton).toBeDefined();
    expect(skeleton?.getAttribute('aria-label')).toBe('Loading content');
    expect(host.textContent).not.toContain('No trajectories recorded yet');
  });

  it('uses distinct React keys for date groups in one project', async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const makeTrajectory = (id: string, startedAt: number) => ({
      id, harness_id: 'codex', native_session_id: id, project_id: 'p1',
      started_at: startedAt, outcome: 'success', coverage: 'complete',
      title: id, visible_event_count: 1,
    });
    mocks.listTrajectories.mockResolvedValueOnce({
      trajectories: [makeTrajectory('today-session', Date.now()), makeTrajectory('yesterday-session', yesterday.getTime())],
      next_cursor: null,
    });
    const warnings = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await act(async () => {
        root.render(<TrajectoryListScreen activeProjectId="p1" onOpenTrajectory={vi.fn()} />);
      });
      expect(host.textContent).toContain('Today');
      expect(host.textContent).toContain('Yesterday');
      expect(warnings.mock.calls.flat().join(' ')).not.toMatch(/same key|unique.*key/i);
    } finally {
      warnings.mockRestore();
    }
  });

  describe('processing from a row', () => {
    const chat = (state: string, extra: Record<string, unknown> = {}) => ({
      trajectory_id: 't1', state, can_process: true, can_skip: false, new_activity: false, ...extra,
    });
    const listed = (processing: unknown) => mocks.listTrajectories.mockResolvedValue({
      trajectories: [{
        id: 't1', harness_id: 'codex', native_session_id: 's1', project_id: 'p1', started_at: Date.now(),
        outcome: 'success', coverage: 'complete', title: 'Fix package installation', visible_event_count: 1, processing,
      }],
      next_cursor: null,
    });
    const show = async (onOpen = vi.fn()) => {
      await act(async () => root.render(<TrajectoryListScreen activeProjectId="p1" onOpenTrajectory={onOpen} />));
      await act(async () => { await Promise.resolve(); });
    };
    const process = () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Process');
    const token = () => host.querySelector('.astryx-token')?.textContent;

    it('shows Waiting in place when Process is clicked on a skipped chat, without opening the chat', async () => {
      listed(chat('skipped'));
      mocks.processTrajectory.mockResolvedValue(chat('waiting', { can_process: false, can_skip: true }));
      const onOpen = vi.fn();
      await show(onOpen);
      expect(token()).toBe('Skipped');

      await act(async () => process()?.click());

      expect(mocks.processTrajectory).toHaveBeenCalledExactlyOnceWith('t1');
      expect(token()).toBe('Waiting');
      expect(process()).toBeUndefined();
      expect(onOpen).not.toHaveBeenCalled();
    });

    it('explains a failed start above the list and keeps the row as it was', async () => {
      listed(chat('skipped'));
      mocks.processTrajectory.mockRejectedValue(new Error('private detail'));
      await show();
      await act(async () => process()?.click());
      expect(document.body.textContent).toContain("Couldn't start processing. Please try again.");
      expect(document.body.textContent).not.toContain('private detail');
      expect(token()).toBe('Skipped');
    });

    it('lists every project together under day headings, each chat naming its project and no IDs or counts', async () => {
      mocks.listTrajectories.mockResolvedValue({
        trajectories: ['p1', 'p2'].map((project, index) => ({
          id: `t${index}`, harness_id: 'codex', native_session_id: `s${index}`, project_id: project, started_at: Date.now(),
          outcome: 'success', coverage: 'complete', title: `Chat ${index}`, visible_event_count: 1, processing: chat('waiting'),
        })),
        next_cursor: null,
      });
      const projects = ['p1', 'p2'].map((project_id) => (
        { project_id, display_name: 'vox', memory_count: 0, candidate_count: 0, trajectory_count: 1, processing_count: 0 }));
      await act(async () => root.render(<TrajectoryListScreen activeProjectId={null} projects={projects} onOpenTrajectory={vi.fn()} />));
      await act(async () => { await Promise.resolve(); });
      expect(host.querySelectorAll('[title="vox"]')).toHaveLength(2);
      const labels = Array.from(host.querySelectorAll('.astryx-token')).map((node) => node.textContent);
      expect(labels.filter((label) => label === 'Waiting')).toHaveLength(2);
      expect(host.textContent).not.toMatch(/ID [0-9a-f]{4}|\d+\+? sessions?/);
      expect(process()).toBeUndefined();
    });

    it('shows a chat the daemon is already working on as moving, with nothing to click', async () => {
      listed(chat('processing', { can_process: false, can_skip: true }));
      mocks.getChatProcessing.mockResolvedValue([chat('processing', { can_process: false })]);
      await show();
      expect(token()).toBe('Processing');
      expect(process()).toBeUndefined();
    });
  });
});
