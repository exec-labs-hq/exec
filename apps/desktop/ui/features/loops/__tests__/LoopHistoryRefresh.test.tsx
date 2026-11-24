import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LoopRunsSection } from '../components/LoopRunsSection.js';
import type { LoopRun } from '../model/loop-run.js';

const mocks = vi.hoisted(() => ({get: vi.fn(), handlers: new Map<string, () => void>()}));
vi.mock('../api/runs.js', () => ({loopGet: mocks.get}));
vi.mock('../../../platform/tauri/events.js', () => ({on: (name: string, handler: () => void) => {
  mocks.handlers.set(name, handler); return Promise.resolve(() => mocks.handlers.delete(name));
}}));
let host: HTMLDivElement;
let root: Root;
const run = (number: number): LoopRun => ({
  id: `run-${number}`, loopId: 'loop-1', pursuitId: `pursuit-${number}`, verdict: 'achieved', summary: `Completed fixture ${number}`,
  userId: 'test-user', organizationId: '', repositoryId: 'repo-1', attemptNo: number, reseatCount: 0,
  trigger: 'manual', threadId: `thread-${number}`, parentConversationId: `conversation-${number}`,
  phase: 'settled', outcome: 'succeeded', briefSnapshot: 'Verify the fixture.', maxRunSeconds: 3600,
  reportTimestampMs: 1000, scheduledForMs: null, deadlineAtMs: null, startedAtMs: 1000, endedAtMs: 2000,
  version: 1, createdAtMs: 1000 * number, updatedAtMs: 2000 * number,
});
const newer = run(2); const older = run(1);
const failed = {
  ...run(3), outcome: 'failed' as const, verdict: null, waitingOnPerson: true,
  summary: 'Agent could not reach the log service.',
};
const timeLimited = {
  ...run(4), outcome: 'time_limit_exceeded' as const, verdict: null, waitingOnPerson: true,
  summary: 'Run reached its time limit.',
};
const tab = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((item) => item.textContent?.startsWith(name))!;
beforeEach(() => {
  vi.useFakeTimers(); Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  mocks.get.mockImplementation(async (_loop: string, cursor?: string) => ({runs: {items: cursor ? [older] : [newer], nextCursor: cursor ? null : 'older-page'}}));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove(); mocks.handlers.clear(); vi.clearAllMocks(); vi.useRealTimers();});
async function loadOlder() {
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={vi.fn()} />));
  const button = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Load older Runs')!;
  await act(async () => button.click());
  expect(host.textContent).toContain('Run #1');
  expect(host.textContent).toContain('Run #2');
}

test('the next poll retains the older history page the person explicitly loaded', async () => {
  await loadOlder();
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(host.textContent).toContain('Run #1');
  expect(host.textContent).toContain('Run #2');
  expect(host.textContent).not.toContain('Load older Runs');
});

test('a Loop change refresh retains loaded older history while updating the latest Run', async () => {
  await loadOlder();
  mocks.get.mockResolvedValue({runs: {items: [{...newer, summary: 'Latest report refreshed'}], nextCursor: 'older-page'}});
  await act(async () => mocks.handlers.get('exec://loops-changed')?.());
  expect(host.textContent).toContain('Latest report refreshed');
  expect(host.textContent).toContain('Run #1');
});

test('a history row shows how the Run ended and opens the exact Run on request', async () => {
  const onOpenRun = vi.fn();
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={onOpenRun} />));
  const row = host.querySelector<HTMLButtonElement>('button[aria-label^="Open Run 2"]')!;
  expect(row.textContent).toContain('Completed fixture 2');
  expect(row.textContent).toContain('Completed');
  expect(row.textContent).toContain('Run #2');
  expect(row.textContent).toContain('Manual');
  expect(row.textContent).toContain('1s');
  const descriptions = (row.getAttribute('aria-describedby') ?? '').split(' ')
    .map((id) => host.ownerDocument.getElementById(id)?.textContent);
  expect(descriptions).toEqual(expect.arrayContaining([
    'Completed fixture 2', 'Manual', '1s', row.querySelector('time')?.textContent,
  ]));
  await act(async () => row.click());
  expect(onOpenRun).toHaveBeenCalledWith('run-2');
});

test('rows are plain text when the screen cannot open a Run', async () => {
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" />));
  expect(host.textContent).toContain('Completed fixture 2');
  expect(host.querySelector('button[aria-label^="Open Run"]')).toBeNull();
});

test('the Needs you tab lists only Runs waiting on the person', async () => {
  mocks.get.mockResolvedValue({ runs: { items: [timeLimited, failed, newer], nextCursor: null } });
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={vi.fn()} />));
  expect(tab('All runs').textContent).toBe('All runs3');
  expect(tab('Needs you').textContent).toBe('Needs you2');
  await act(async () => tab('Needs you').click());
  expect(tab('Needs you').getAttribute('aria-selected')).toBe('true');
  expect(host.textContent).toContain('Agent could not reach the log service.');
  expect(host.querySelector('button[aria-label="Open Run 4, Needs you"]')).not.toBeNull();
  expect(host.textContent).not.toContain('Completed fixture 2');
  await act(async () => tab('All runs').click());
  expect(host.textContent).toContain('Completed fixture 2');
});

test('the Needs you tab says so when nothing is waiting, and points at older pages when there are some', async () => {
  mocks.get.mockResolvedValue({ runs: { items: [newer], nextCursor: null } });
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={vi.fn()} />));
  await act(async () => tab('Needs you').click());
  expect(host.textContent).toContain('Nothing is waiting on you.');

  mocks.get.mockResolvedValue({ runs: { items: [newer], nextCursor: 'older-page' } });
  await act(async () => mocks.handlers.get('exec://loops-changed')?.());
  expect(host.textContent).toContain('Load older Runs to keep looking.');
});

test('a refresh removes a resolved failure from Needs you and preserves its outcome in All runs', async () => {
  mocks.get.mockResolvedValue({ runs: { items: [timeLimited, failed], nextCursor: null } });
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={vi.fn()} />));
  await act(async () => tab('Needs you').click());
  expect(host.textContent).toContain(failed.summary);

  mocks.get.mockResolvedValue({ runs: { items: [timeLimited, { ...failed, waitingOnPerson: false }], nextCursor: null } });
  await act(async () => mocks.handlers.get('exec://loops-changed')?.());
  expect(tab('Needs you').textContent).toBe('Needs you1');
  expect(host.textContent).not.toContain(failed.summary);

  await act(async () => tab('All runs').click());
  expect(host.querySelector('button[aria-label="Open Run 3, Failed"]')?.textContent).toContain(failed.summary);
});

test('both tab counts stay hidden until the final page is loaded', async () => {
  mocks.get.mockImplementation(async (_loop: string, cursor?: string) => ({
    runs: { items: cursor ? [older] : [failed], nextCursor: cursor ? null : 'older-page' },
  }));
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={vi.fn()} />));
  expect(tab('All runs').textContent).toBe('All runs');
  expect(tab('Needs you').textContent).toBe('Needs you');

  const load = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Load older Runs')!;
  await act(async () => load.click());
  expect(tab('All runs').textContent).toBe('All runs2');
  expect(tab('Needs you').textContent).toBe('Needs you1');
});

test('the history panel accepts keyboard focus', async () => {
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={vi.fn()} />));
  const panel = host.querySelector<HTMLElement>('[role="tabpanel"]')!;
  expect(panel.tabIndex).toBe(0);
  panel.focus();
  expect(host.ownerDocument.activeElement).toBe(panel);
});

test('the history panel owns pagination', async () => {
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={vi.fn()} />));
  expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain('Load older Runs');
});

test('arrow keys move between the history tabs', async () => {
  await act(async () => root.render(<LoopRunsSection loopId="loop-1" onOpenRun={vi.fn()} />));
  const all = host.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
  await act(async () => all.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Needs you');
});
