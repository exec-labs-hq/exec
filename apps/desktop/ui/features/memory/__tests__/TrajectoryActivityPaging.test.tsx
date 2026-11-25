import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrajectoryDetailScreen } from '../screens/TrajectoryDetailScreen.js';

const mocks = vi.hoisted(() => ({ getTrajectory: vi.fn() }));
vi.mock('../api/client.js', () => ({ getTrajectory: mocks.getTrajectory }));

const trajectory = {
  id: 't1', harness_id: 'codex', native_session_id: 's1', project_id: 'p1', started_at: 1_710_000_000,
  outcome: 'success', coverage: 'complete', title: 'Long session', visible_event_count: 45,
};
const event = (sequence: number) => ({
  id: `e${sequence}`, trajectory_id: 't1', logical_key: `k${sequence}`, sequence, occurred_at: 1_710_000_000,
  event_kind: 'user_message', role: 'user', content_redacted: `message ${sequence}`, truncated: false,
});
const page = (from: number, count: number, next: string | null) => ({
  trajectory, events: Array.from({ length: count }, (_, index) => event(from + index)), next_cursor: next,
});

let host: HTMLDivElement;
let root: Root;
const rows = () => (host.textContent?.match(/message \d+/g) ?? []).length;
const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label);

async function render() {
  await act(async () => {
    root.render(<TrajectoryDetailScreen trajectoryId="t1" onBack={vi.fn()} onNavigate={vi.fn()} />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.getTrajectory.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('Activity loads in pages', () => {
  it('asks for one page, shows it, and loads the next only on request', async () => {
    mocks.getTrajectory
      .mockResolvedValueOnce(page(1, 20, '20:e20'))
      .mockResolvedValueOnce(page(21, 20, '40:e40'));
    await render();

    expect(mocks.getTrajectory).toHaveBeenCalledTimes(1);
    expect(mocks.getTrajectory).toHaveBeenLastCalledWith('t1', { limit: 20 });
    expect(rows()).toBe(20);

    await act(async () => button('Show 20 more')?.click());
    expect(mocks.getTrajectory).toHaveBeenLastCalledWith('t1', { limit: 20, cursor: '20:e20' });
    expect(rows()).toBe(40);
  });

  it('offers no more once the last page arrives', async () => {
    mocks.getTrajectory.mockResolvedValueOnce(page(1, 5, null));
    await render();
    expect(rows()).toBe(5);
    expect(button('Show 20 more')).toBeUndefined();
  });

  it('keeps loaded events and lets the person retry when a page fails', async () => {
    mocks.getTrajectory
      .mockResolvedValueOnce(page(1, 20, '20:e20'))
      .mockRejectedValueOnce(new Error('Memory is unavailable right now.'))
      .mockResolvedValueOnce(page(21, 5, null));
    await render();

    await act(async () => button('Show 20 more')?.click());
    expect(rows()).toBe(20);
    expect(document.body.textContent).toContain('Could not load more activity.');

    await act(async () => button('Show 20 more')?.click());
    expect(rows()).toBe(25);
    expect(document.body.textContent).not.toContain('Could not load more activity.');
  });

  it('never repeats an event a page returns twice', async () => {
    mocks.getTrajectory
      .mockResolvedValueOnce(page(1, 20, '20:e20'))
      .mockResolvedValueOnce(page(20, 3, null));
    await render();
    await act(async () => button('Show 20 more')?.click());
    expect(rows()).toBe(22);
  });
});

describe('Later pages never need the session record', () => {
  it('keeps the first page record when a later page omits it', async () => {
    mocks.getTrajectory
      .mockResolvedValueOnce(page(1, 20, '20:e20'))
      .mockResolvedValueOnce({ events: [event(21)], next_cursor: null });
    await render();
    await act(async () => button('Show 20 more')?.click());
    expect(rows()).toBe(21);
    expect(host.textContent).toContain('Long session');
  });

  it('tells the person when an expanded event was clipped', async () => {
    mocks.getTrajectory.mockResolvedValueOnce({
      trajectory, events: [{ ...event(1), truncated: true }], next_cursor: null,
    });
    await render();
    expect(host.textContent).not.toContain('Only the first part is shown.');
    await act(async () => (host.querySelector('[role="button"][aria-expanded]') as HTMLElement).click());
    expect(host.textContent).toContain('Only the first part is shown.');
  });
});
