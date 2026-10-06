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

test('a history row expands its saved facts and opens the exact Run on request',async()=>{
 const onOpenRun=vi.fn();await act(async()=>root.render(<LoopRunsSection loopId="loop-1" onOpenRun={onOpenRun}/>));
 const row=host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;expect(row.getAttribute('aria-expanded')).toBe('false');
 await act(async()=>row.click());expect(row.getAttribute('aria-expanded')).toBe('true');
 expect(host.textContent).toContain('Goal for this Run');expect(host.textContent).toContain('Verify the fixture.');
 await act(async()=>[...host.querySelectorAll('button')].find(button=>button.textContent==='Open Run')!.click());expect(onOpenRun).toHaveBeenCalledWith('run-2');
});
