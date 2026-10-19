import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrajectoryListScreen } from '../screens/TrajectoryListScreen.js';

const mocks = vi.hoisted(() => ({ listTrajectories: vi.fn(), processTrajectory: vi.fn(), renders: { count: 0 } }));
vi.mock('../api/client.js', () => ({ listTrajectories: mocks.listTrajectories, processTrajectory: mocks.processTrajectory }));
vi.mock('../components/TrajectoryRow.js', () => ({
  TrajectoryRow: (props: { trajectory: { id: string }; onClick: () => void; onProcess?: () => void }) => {
    mocks.renders.count += 1;
    return <button type="button" data-row={props.trajectory.id} onClick={props.onClick} onDoubleClick={props.onProcess}>{props.trajectory.id}</button>;
  },
}));

const row = (id: string) => ({
  id, harness_id: 'codex', native_session_id: id, project_id: 'p1', started_at: Date.now(),
  outcome: 'success', coverage: 'complete', title: id, visible_event_count: 1,
});

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.renders.count = 0;
  mocks.listTrajectories.mockReset();
  mocks.listTrajectories.mockResolvedValue({ trajectories: [row('a'), row('b'), row('c')], next_cursor: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (onOpen: (id: string) => void) => act(async () => {
  root.render(<TrajectoryListScreen activeProjectId="p1" onOpenTrajectory={onOpen} />);
});

describe('A long list does not redraw every row for unrelated updates', () => {
  it('leaves rows alone when the parent re-renders with new callback identities', async () => {
    await render(vi.fn());
    const afterFirst = mocks.renders.count;
    expect(afterFirst).toBeGreaterThanOrEqual(3);

    await render(vi.fn());
    await render(vi.fn());
    expect(mocks.renders.count).toBe(afterFirst);
  });

  it('still opens through the newest handler, never a stale one', async () => {
    const stale = vi.fn();
    const latest = vi.fn();
    await render(stale);
    await render(latest);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-row="b"]')?.click());
    expect(latest).toHaveBeenCalledWith('b');
    expect(stale).not.toHaveBeenCalled();
  });

  it('redraws only the rows that have an action button when Process starts on one row', async () => {
    mocks.listTrajectories.mockResolvedValue({
      trajectories: [
        { ...row('a'), processing: { trajectory_id: 'a', state: 'skipped', can_process: true, can_skip: false, new_activity: false } },
        { ...row('b'), processing: { trajectory_id: 'b', state: 'done', can_process: true, can_skip: false, new_activity: false } },
        { ...row('c'), processing: { trajectory_id: 'c', state: 'done', can_process: true, can_skip: false, new_activity: false } },
      ],
      next_cursor: null,
    });
    await render(vi.fn());
    const afterLoad = mocks.renders.count;
    mocks.processTrajectory.mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-row="a"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(mocks.renders.count).toBe(afterLoad + 1);
  });
});
