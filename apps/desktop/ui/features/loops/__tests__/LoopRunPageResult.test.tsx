import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LoopRunPage } from '../screens/LoopRunPage.js';
import { runPage } from './LoopRun-fixtures.js';

const mocks = vi.hoisted(() => ({ get: vi.fn(), history: vi.fn(), events: new Map<string, (payload?: unknown) => void>() }));
vi.mock('../api/run-page.js', () => ({ loopRunGet: mocks.get, loopRunResume: vi.fn() }));
vi.mock('../api/runs.js', () => ({ loopGet: mocks.history }));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn((name: string, handler: (payload?: unknown) => void) => {
    mocks.events.set(name, handler);
    return Promise.resolve(() => { if (mocks.events.get(name) === handler) mocks.events.delete(name); });
  }),
}));
vi.mock('../../conversations/transcript/public.js', () => ({
  HarnessThreadView: ({ conversationId }: { conversationId: string }) => <div data-testid="transcript">{conversationId}</div>,
  useCopyFeedback: (text: string) => ({ copied: false, copy: () => navigator.clipboard.writeText(text) }),
}));
vi.mock('../../workspace/public.js', () => ({ MarkdownPreview: ({ content }: { content: string }) => <p>{content}</p> }));

let host: HTMLDivElement;
let root: Root;
const openRun = vi.fn();
const finished = (patch = {}) => runPage({
  pause: null, resume: { allowed: false, refusal: 'not_paused', messageRequired: false },
  run: { ...runPage().run, outcome: 'succeeded', verdict: 'achieved' }, report: 'Found 2 new errors.', ...patch,
});
const stub = (id: string) => ({ id });

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  mocks.get.mockResolvedValue(finished());
  mocks.history.mockResolvedValue({ runs: { items: [stub('run-2'), stub('run-1'), stub('run-0')], nextCursor: null } });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});
const render = (runId = 'run-1') => act(async () => root.render(
  <LoopRunPage loopId="loop-1" runId={runId} onBack={vi.fn()} onOpenRun={openRun} onOpenWorkspace={vi.fn()} />,
));
const button = (label: string) => [...host.querySelectorAll('button')].find((item) => item.textContent === label || item.getAttribute('aria-label') === label);

test('a finished Run leads with its report as the final result, and the chat follows', async () => {
  await render();
  const headings = [...host.querySelectorAll('h2')].map((item) => item.textContent);
  expect(headings.slice(0, 3)).toEqual(['Final result', 'Conversation', 'Activity']);
  expect(host.textContent).toContain('Found 2 new errors.');
  expect(host.querySelector('[data-testid="transcript"]')?.textContent).toBe('old-conversation');
});

test('without a report the result says how the Run ended, and there is nothing to copy', async () => {
  mocks.get.mockResolvedValue(finished({ report: null }));
  await render();
  expect(host.textContent).toContain('Run completed.');
  expect(button('Copy')).toBeUndefined();
});

test('without a report the agent\'s own summary is the result, not a canned sentence', async () => {
  mocks.get.mockResolvedValue(finished({ report: null, summary: 'Checked 12 modules and found no drift.' }));
  await render();
  expect(host.textContent).toContain('Checked 12 modules and found no drift.');
  expect(host.querySelector('section[aria-label="Final result"]')?.textContent).not.toContain('Run completed.');
});

test('a report wins over the summary', async () => {
  mocks.get.mockResolvedValue(finished({ summary: 'Short version.' }));
  await render();
  expect(host.textContent).toContain('Found 2 new errors.');
  expect(host.textContent).not.toContain('Short version.');
});

test.each([
  ['achieved', 'Final result'],
  ['continue', 'Handoff to next Run'],
] as const)('labels a settled %s result', async (verdict, title) => {
  mocks.get.mockResolvedValue(finished({
    run: { ...finished().run, verdict }, report: null, summary: 'Verify the staging results.',
  }));
  await render();
  expect(host.querySelector(`section[aria-label="${title}"]`)?.textContent).toContain('Verify the staging results.');
});

test('a blocked Run can show a report so far while keeping its question separate', async () => {
  const blocked = runPage();
  const question = blocked.pause!.question!;
  mocks.get.mockResolvedValue(runPage({
    run: { ...blocked.run, verdict: 'blocked' }, report: 'The first check passed.', summary: question,
  }));
  await render();
  const result = host.querySelector('section[aria-label="Report so far"]');
  expect(result?.textContent).toContain('The first check passed.');
  expect(result?.textContent).not.toContain(question);

  mocks.get.mockResolvedValue(runPage({ run: { ...blocked.run, verdict: 'blocked' }, summary: question }));
  await act(async () => mocks.events.get('exec://loop-run-changed')?.({ runId: 'run-1' }));
  expect(host.querySelector('section[aria-label="Report so far"]')).toBeNull();
  expect(host.querySelector('section[aria-label="Final result"]')).toBeNull();
  expect(host.textContent).toContain(question);
});

test('a running Run shows Result', async () => {
  mocks.get.mockResolvedValue(finished({
    run: { ...finished().run, phase: 'running', verdict: null, outcome: null }, report: null,
  }));
  await render();
  expect(host.querySelector('section[aria-label="Result"]')?.textContent).toContain('Working');
});

test('Copy puts the report on the clipboard', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  await render();
  await act(async () => button('Copy')!.click());
  expect(writeText).toHaveBeenCalledWith('Found 2 new errors.');
});

test('closing the conversation unmounts the transcript, and reopening mounts it again', async () => {
  await render();
  const details = [...host.querySelectorAll('details')].find((item) => item.textContent?.includes('Conversation'))!;
  await act(async () => { details.open = false; details.dispatchEvent(new Event('toggle')); });
  expect(host.querySelector('[data-testid="transcript"]')).toBeNull();
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')); });
  expect(host.querySelector('[data-testid="transcript"]')).not.toBeNull();
});

test('Conversation and Activity keep their open and closed states through polling', async () => {
  vi.useFakeTimers();
  await render();
  const disclosure = (title: string) => [...host.querySelectorAll('details')]
    .find((item) => item.querySelector('summary')?.textContent?.includes(title))!;
  const conversation = disclosure('Conversation');
  const activity = disclosure('Activity');
  const toggle = (details: HTMLDetailsElement, open: boolean) => {
    details.open = open;
    details.dispatchEvent(new Event('toggle'));
  };

  await act(async () => { toggle(conversation, false); toggle(activity, true); });
  mocks.get.mockResolvedValue(finished({ report: 'Updated result after polling.' }));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(host.textContent).toContain('Updated result after polling.');
  expect(conversation.open).toBe(false);
  expect(activity.open).toBe(true);
  expect(host.querySelector('[data-testid="transcript"]')).toBeNull();

  await act(async () => { toggle(conversation, true); toggle(activity, false); });
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(mocks.get).toHaveBeenCalledTimes(3);
  expect(conversation.open).toBe(true);
  expect(activity.open).toBe(false);
  expect(host.querySelector('[data-testid="transcript"]')).not.toBeNull();
});

test('a Run with no bound conversation says so instead of mounting a chat', async () => {
  mocks.get.mockResolvedValue(finished({ workspace: null }));
  await render();
  expect(host.querySelector('[data-testid="transcript"]')).toBeNull();
  expect(host.textContent).toContain('No conversation is available for this Run.');
});

test('Previous and Next step to the older and newer Run', async () => {
  await render();
  await act(async () => button('Previous Run')!.click());
  expect(openRun).toHaveBeenLastCalledWith('loop-1', 'run-0');
  await act(async () => button('Next Run')!.click());
  expect(openRun).toHaveBeenLastCalledWith('loop-1', 'run-2');
});

test('keeps the focused stepper mounted and inert while the next Run is loading', async () => {
  await render();
  const next = button('Next Run')!;
  next.focus();
  expect(document.activeElement).toBe(next);

  let answer!: (value: Awaited<ReturnType<typeof mocks.history>>) => void;
  mocks.history.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  await render('run-2');
  expect(button('Next Run')).toBe(next);
  expect(next.getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(next);
  await act(async () => next.click());
  expect(openRun).not.toHaveBeenCalled();
  await act(async () => answer({ runs: { items: [stub('run-3'), stub('run-2')], nextCursor: null } }));
  expect(document.activeElement).toBe(next);
  await act(async () => next.click());
  expect(openRun).toHaveBeenCalledWith('loop-1', 'run-3');
});

test('a Loops change updates the next Run without navigating away', async () => {
  mocks.history.mockResolvedValueOnce({ runs: { items: [stub('run-1'), stub('run-0')], nextCursor: null } });
  await render();
  expect(button('Next Run')?.disabled).toBe(true);
  mocks.history.mockResolvedValue({ runs: { items: [stub('run-2'), stub('run-1'), stub('run-0')], nextCursor: null } });
  await act(async () => mocks.events.get('exec://loops-changed')?.());
  expect(button('Next Run')?.disabled).toBe(false);
  await act(async () => button('Next Run')?.click());
  expect(openRun).toHaveBeenCalledWith('loop-1', 'run-2');
});

test('the oldest Run cannot go back, and a Run beyond the first page shows no stepper', async () => {
  mocks.history.mockResolvedValue({ runs: { items: [stub('run-2'), stub('run-1')], nextCursor: null } });
  await render();
  expect((button('Previous Run') as HTMLButtonElement).disabled).toBe(true);
  expect((button('Next Run') as HTMLButtonElement).disabled).toBe(false);

  mocks.history.mockResolvedValue({ runs: { items: [stub('run-9')], nextCursor: 'more' } });
  await act(async () => root.render(
    <LoopRunPage loopId="loop-1" runId="run-1" onBack={vi.fn()} onOpenRun={openRun} onOpenWorkspace={vi.fn()} key="again" />,
  ));
  expect(host.querySelector('nav[aria-label="Runs"]')).toBeNull();
});

test('a failed history read never blocks the Run page', async () => {
  mocks.history.mockRejectedValue(new Error('offline'));
  await render();
  expect(host.textContent).toContain('Found 2 new errors.');
  expect(host.querySelector('nav[aria-label="Runs"]')).toBeNull();
});
