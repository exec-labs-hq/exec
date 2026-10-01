import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrajectoryListScreen } from '../screens/TrajectoryListScreen.js';

const mocks = vi.hoisted(() => ({
  listTrajectories: vi.fn(),
}));

vi.mock('../api/client.js', () => ({
  listTrajectories: mocks.listTrajectories,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.listTrajectories.mockReset();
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
    const agentFilter = host.querySelector('select[aria-label="Filter by agent"]');
    expect(selector).not.toBeNull();
    expect(agentFilter).not.toBeNull();
    expect(selector?.parentElement).toBe(agentFilter?.parentElement);
  });

  it('shows a retryable error rather than an empty state when loading fails', async () => {
    mocks.listTrajectories.mockRejectedValueOnce(new Error('connection failed'));
    await act(async () => {
      root.render(<TrajectoryListScreen activeProjectId="p1" onOpenTrajectory={vi.fn()} />);
    });
    expect(host.textContent).toContain('Memory is unavailable right now.');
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
          activeProjectName="Vox"
          onOpenTrajectory={onOpen}
        />,
      );
    });

    // Let state settle
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(host.querySelector('input[type="search"]')).not.toBeNull();
    expect(host.querySelectorAll('select').length).toBe(1);
    expect(host.textContent).toContain('Fix package installation');
    expect(host.textContent).toContain('42 visible events');
    expect(host.textContent).toContain('Succeeded');
    expect(host.textContent).toContain('Worth reviewing');

    // Click the trajectory row
    const rowButton = host.querySelectorAll('button')[0];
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
          activeProjectName="Vox"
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
          activeProjectName="Vox"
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
});
