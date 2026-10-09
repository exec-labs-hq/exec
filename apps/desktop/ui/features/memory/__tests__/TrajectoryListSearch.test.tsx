import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrajectoryListScreen } from '../screens/TrajectoryListScreen.js';

const mocks = vi.hoisted(() => ({ listTrajectories: vi.fn() }));
vi.mock('../api/client.js', () => ({ listTrajectories: mocks.listTrajectories }));

const row = (id: string, title = id, startedAt = Date.now()) => ({
  id, harness_id: 'codex', native_session_id: id, project_id: 'p1', started_at: startedAt,
  outcome: 'success', coverage: 'complete', title, visible_event_count: 1,
});
const page = (rows: ReturnType<typeof row>[], next: string | null = null) => ({ trajectories: rows, next_cursor: next });

let host: HTMLDivElement;
let root: Root;
const search = () => host.querySelector<HTMLInputElement>('input[type="search"]')!;
const lastArgs = () => mocks.listTrajectories.mock.calls.at(-1)?.[0];

async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search(), text);
    search().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const flush = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  mocks.listTrajectories.mockReset();
  mocks.listTrajectories.mockResolvedValue(page([row('first')]));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<TrajectoryListScreen activeProjectId="p1" onOpenTrajectory={vi.fn()} />);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('Session search is answered by the server', () => {
  it('sends the typed text once typing pauses, and shows what the server returns', async () => {
    mocks.listTrajectories.mockResolvedValueOnce(page([row('deep-match', 'Old unrelated title')]));
    await type('migration');
    expect(mocks.listTrajectories).toHaveBeenCalledTimes(1);
    await flush(400);
    expect(lastArgs()).toMatchObject({ query: 'migration', cursor: null });
    // The server matched on event text, so the row need not contain the typed word.
    expect(host.textContent).toContain('Old unrelated title');
    expect(host.textContent).not.toContain('first');
  });

  it('makes one request for a burst of keystrokes', async () => {
    for (const text of ['m', 'mi', 'mig']) {
      await type(text);
      await flush(100);
    }
    await flush(400);
    expect(mocks.listTrajectories).toHaveBeenCalledTimes(2);
    expect(lastArgs()).toMatchObject({ query: 'mig' });
  });

  it('keeps the current rows on screen while a search loads', async () => {
    mocks.listTrajectories.mockReturnValueOnce(new Promise(() => {}));
    await type('slow');
    await flush(400);
    expect(host.textContent).toContain('first');
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('never lets a slow earlier answer replace a newer one', async () => {
    let releaseOld!: (value: unknown) => void;
    mocks.listTrajectories.mockReturnValueOnce(new Promise((resolve) => { releaseOld = resolve; }));
    mocks.listTrajectories.mockResolvedValueOnce(page([row('new-answer')]));
    await type('old');
    await flush(400);
    await type('new');
    await flush(400);
    expect(host.textContent).toContain('new-answer');
    await act(async () => releaseOld(page([row('old-answer')])));
    expect(host.textContent).toContain('new-answer');
    expect(host.textContent).not.toContain('old-answer');
  });

  it('pages a search with its cursor and the same text', async () => {
    mocks.listTrajectories.mockResolvedValueOnce(page([row('a')], 'cursor-1'));
    await type('text');
    await flush(400);
    mocks.listTrajectories.mockResolvedValueOnce(page([row('b')]));
    const more = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Load more');
    await act(async () => more?.click());
    expect(lastArgs()).toMatchObject({ query: 'text', cursor: 'cursor-1' });
    expect(host.textContent).toContain('a');
    expect(host.textContent).toContain('b');
  });

  it('lists everything again when the text is cleared', async () => {
    await type('x');
    await flush(400);
    await type('');
    await flush(400);
    expect(lastArgs()).toMatchObject({ query: null });
  });

  it('does not claim no results while a new search is still pending', async () => {
    mocks.listTrajectories.mockResolvedValueOnce(page([]));
    await type('none');
    await flush(400);
    expect(host.textContent).toContain('No matching trajectories found');
    await type('nonexistent');
    expect(host.textContent).not.toContain('No matching trajectories found');
  });
});

describe('Counts say what is loaded', () => {
  it('marks a group as a lower bound while more sessions remain', async () => {
    mocks.listTrajectories.mockResolvedValueOnce(page([row('a'), row('b')], 'more'));
    await act(async () => {
      root.render(<TrajectoryListScreen activeProjectId="p2" onOpenTrajectory={vi.fn()} />);
    });
    expect(host.textContent).toContain('2+ sessions');
  });

  it('shows an exact count once everything is loaded', async () => {
    expect(host.textContent).toContain('1 session');
    expect(host.textContent).not.toContain('1+ session');
  });
});
