import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TrajectoryRow } from '../components/TrajectoryRow.js';
import type { TrajectoryRecord } from '../model/types.js';
import { TrajectoryListScreen } from '../screens/TrajectoryListScreen.js';

const mocks = vi.hoisted(() => ({ listTrajectories: vi.fn() }));
vi.mock('../api/client.js', () => ({ listTrajectories: mocks.listTrajectories }));

let host: HTMLDivElement;
let root: Root;

const rollout = 'rollout-2026-09-27T15-43-50-01a0e25b-522b-7173-8858-39f83d58a1e3';
const base: TrajectoryRecord = {
  id: 't1', harness_id: 'codex', native_session_id: rollout, project_id: 'p1',
  started_at: Date.now() - 10_000, ended_at: Date.now(), outcome: 'completed', coverage: 'complete',
  title: `codex session ${rollout}`, summary: 'Fix the usage button alignment', visible_event_count: 17,
};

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

it('shows the person request instead of a raw rollout ID and keeps the ID as secondary detail', async () => {
  await act(async () => root.render(<TrajectoryRow trajectory={base} onClick={vi.fn()} onProcess={vi.fn()} />));

  expect(host.querySelector('h3')?.textContent).toBe('Fix the usage button alignment');
  expect(host.textContent).not.toContain(`codex session ${rollout}`);
  expect(host.querySelector('button[title]')?.getAttribute('title')).toContain(rollout);
  expect(host.textContent).toContain('Completed');
  const token = host.querySelector('.astryx-token');
  expect(token?.textContent).toBe('Completed');
  expect(token?.getAttribute('data-size')).toBe('sm');
  expect(token?.getAttribute('data-color')).toBe('green');
  expect(host.textContent).not.toContain('Unknown');
  expect(Array.from(host.querySelectorAll('button')).some((button) => button.getAttribute('aria-label') === 'Process now: Fix the usage button alignment')).toBe(true);
});

it('falls back to the agent name when no request exists and stays truthful about unknown outcomes', async () => {
  await act(async () => root.render(<TrajectoryRow
    trajectory={{ ...base, summary: null, outcome: 'unknown' }}
    onClick={vi.fn()}
  />));
  expect(host.querySelector('h3')?.textContent).toBe('Codex session');
  const token = host.querySelector('.astryx-token');
  expect(token?.textContent).toBe('Ended');
  expect(token?.getAttribute('data-color')).toBe('gray');
  const status = Array.from(host.querySelectorAll('span')).find((span) => span.textContent === 'Ended');
  expect(status).toBeDefined();
});

it.each([
  ['DONE', 'Completed'], ['ok', 'Completed'], ['ERROR', 'Failed'], ['aborted', 'Stopped'], ['RUNNING', 'Running'],
])('maps the %s outcome to %s', async (outcome, label) => {
  await act(async () => root.render(<TrajectoryRow trajectory={{ ...base, outcome }} onClick={vi.fn()} />));
  expect(host.textContent).toContain(label);
});

it('shows Reviewed when the trajectory has been judged', async () => {
  await act(async () => root.render(<TrajectoryRow
    trajectory={{ ...base, judged_at: 1_710_000_000 }}
    onClick={vi.fn()}
  />));
  const token = host.querySelector('.astryx-token');
  expect(token?.textContent).toBe('Reviewed');
  expect(token?.getAttribute('data-color')).toBe('green');
});

it('shows Skipped with gray token when the trajectory was skipped by free filter', async () => {
  await act(async () => root.render(<TrajectoryRow
    trajectory={{ ...base, judged_at: 1_710_000_000, judgement: { gate_reason: 'too_small' } }}
    onClick={vi.fn()}
  />));
  const token = host.querySelector('.astryx-token');
  expect(token?.textContent).toBe('Skipped');
  expect(token?.getAttribute('data-color')).toBe('gray');
});

it('shows warning icon when the trajectory status is failed', async () => {
  await act(async () => root.render(<TrajectoryRow
    trajectory={{ ...base, outcome: 'ERROR' }}
    onClick={vi.fn()}
  />));
  const token = host.querySelector('.astryx-token');
  expect(token?.textContent).toBe('Failed');
  expect(token?.getAttribute('data-color')).toBe('red');
  expect(token?.querySelector('svg')).toBeDefined();
});

it('asks the server to search by what the person typed from the displayed title', async () => {
  mocks.listTrajectories
    .mockResolvedValueOnce({ trajectories: [base, { ...base, id: 't2', summary: 'Rename the ledger writer' }], next_cursor: null })
    .mockResolvedValueOnce({ trajectories: [base], next_cursor: null });
  await act(async () => root.render(<TrajectoryListScreen activeProjectId="p1" onOpenTrajectory={vi.fn()} />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'usage button');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
  expect(mocks.listTrajectories).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'usage button' }));
  expect(host.textContent).toContain('Fix the usage button alignment');
  expect(host.textContent).not.toContain('Rename the ledger writer');
});

it('keeps a very long request on one truncated line and the action label short', async () => {
  const long = `Use only Exec's built-in tools. ${'Open three tabs in parallel. '.repeat(40)}`;
  await act(async () => root.render(<TrajectoryRow trajectory={{ ...base, summary: long }} onClick={vi.fn()} onProcess={vi.fn()} />));
  const title = host.querySelector('h3 button')!;
  expect(title.className).toContain('truncate');
  expect(title.getAttribute('title')).toContain('Open three tabs');
  const process = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Process');
  expect(process?.getAttribute('aria-label')).toContain('Process now:');
  expect(host.querySelectorAll('button').length).toBe(2);
});
