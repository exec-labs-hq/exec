import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LoopRunPage } from '../screens/LoopRunPage.js';
import { runPage, resumedPage } from './LoopRun-fixtures.js';
import type { LoopRunSnapshot } from '../model/run-page.js';

const mocks = vi.hoisted(() => ({ get: vi.fn(), resume: vi.fn(), handlers: new Map<string, (payload: unknown) => void>() }));
vi.mock('../api/run-page.js', () => ({ loopRunGet: mocks.get, loopRunResume: mocks.resume }));
vi.mock('../../../platform/tauri/events.js', () => ({ on: vi.fn((name, handler) => { mocks.handlers.set(name, handler); return Promise.resolve(() => mocks.handlers.delete(name)); }) }));
vi.mock('../../conversations/transcript/public.js', () => ({
  HarnessThreadView: ({ conversationId }: { conversationId: string }) => <div data-testid="transcript">{conversationId}</div>,
  useCopyFeedback: () => ({ copied: false, copy: vi.fn() }),
}));
vi.mock('../../workspace/public.js', () => ({ MarkdownPreview: ({ content }: { content: string }) => <p>{content}</p> }));
let host: HTMLDivElement;
let root: Root;
let source: LoopRunSnapshot;
let target: LoopRunSnapshot;
const openWorkspace = vi.fn();
const openRun = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  source = runPage(); target = resumedPage();
  mocks.get.mockImplementation(async (_loop, run) => run === 'run-1' ? source : target);
  mocks.resume.mockResolvedValue({ runId: 'run-2', admitted: true, reasonCode: null });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  mocks.handlers.clear(); vi.clearAllMocks(); vi.useRealTimers();
});
async function render(): Promise<void> {
  await act(async () => root.render(<LoopRunPage loopId="loop-1" runId="run-1" onBack={vi.fn()} onOpenRun={openRun} onOpenWorkspace={openWorkspace} />));
}
const resumeButton = (): HTMLButtonElement => [...host.querySelectorAll('button')].find((button) => button.textContent === 'Resume Run')!;
async function answer(text = 'Use registry A.'): Promise<void> {
  const input = host.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function start(): Promise<void> {
  source = { ...source, run: { ...source.run, resumedBy: 'run-2' } };
  await act(async () => resumeButton().click());
}

test('the Run page shows the actual issue, question, timeline and raw details', async () => {
  await render();
  expect(host.textContent).toContain('Which registry should I publish to?');
  expect(host.textContent).toContain('Choose the registry.');
  expect(host.textContent).toContain('Run started');
  expect(host.textContent).toContain('Registry A or registry B');
  expect(resumeButton().disabled).toBe(true);
  await answer(); expect(resumeButton().disabled).toBe(false);
});

test('failure context is optional and a result Run has no answer box', async () => {
  source = runPage({ pause: { ...runPage().pause!, awaitingInput: false, question: null }, resume: { allowed: true, refusal: null, messageRequired: false } });
  await render(); expect(resumeButton().disabled).toBe(false);
  source = runPage({ pause: null, resume: { allowed: false, refusal: 'not_paused', messageRequired: false }, report: '# Report\nDependencies are current.' });
  await act(async () => mocks.handlers.get('exec://loop-run-changed')?.({ runId: 'run-1' }));
  expect(host.querySelector('textarea')).toBeNull();
  expect(host.textContent).toContain('Dependencies are current.');
});

test('a refused resume keeps the answer and shows the reason', async () => {
  mocks.resume.mockResolvedValue({ runId: null, admitted: false, reasonCode: 'too_close_to_next_time' });
  await render(); await answer();
  await act(async () => resumeButton().click());
  expect(host.querySelector('textarea')!.value).toBe('Use registry A.');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('The next run is due in less than 10 minutes.');
  expect(openWorkspace).not.toHaveBeenCalled();
});

test('resume opens once after the new conversation is bound, never for the old one', async () => {
  await render(); await answer(); await start();
  expect(openWorkspace).not.toHaveBeenCalled();
  target = resumedPage({ run: { ...target.run, phase: 'running' }, workspace: { ...target.workspace!, conversationId: 'new-conversation' } });
  await act(async () => mocks.handlers.get('exec://loop-run-changed')?.({ runId: 'run-2' }));
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('thread-1', 'new-conversation');
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(openWorkspace).toHaveBeenCalledTimes(1);
});

test('polling repairs a lost bind event without starting another Run', async () => {
  await render(); await answer(); await start();
  target = resumedPage({ run: { ...target.run, phase: 'running' }, workspace: { ...target.workspace!, conversationId: 'new-conversation' } });
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('thread-1', 'new-conversation');
  expect(mocks.resume).toHaveBeenCalledTimes(1);
});

test('an existing live Run from another pursuit is never opened as this resume', async () => {
  mocks.resume.mockResolvedValue({ runId: 'unrelated-run', admitted: false, reasonCode: 'already_running' });
  await render(); await answer();
  await act(async () => resumeButton().click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('The Loop is working.');
  expect(host.querySelector('textarea')!.value).toBe('Use registry A.');
  expect(openWorkspace).not.toHaveBeenCalled();
});

test('an answer exceeding the native byte limit cannot be submitted', async () => {
  await render(); await answer('🙂'.repeat(1100));
  expect(resumeButton().disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('Keep your answer within 4 KiB.');
  expect(mocks.resume).not.toHaveBeenCalled();
});

test('a failed Run read offers recovery and reveals no stale result', async () => {
  mocks.get.mockRejectedValueOnce(new Error('unavailable'));
  await render();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain("Couldn't load this Run. Try again.");
  expect(host.textContent).not.toContain('Choose the registry.');
  const retry = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Try again')!;
  await act(async () => retry.click());
  expect(host.textContent).toContain('Choose the registry.');
});

test('still starting after 60 seconds keeps the answer and does not redirect', async () => {
  await render(); await answer(); await start();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(host.textContent).toContain('Still starting');
  expect(host.querySelector('textarea')!.value).toBe('Use registry A.');
  expect(openWorkspace).not.toHaveBeenCalled();
  target = resumedPage({ run: { ...target.run, phase: 'running' }, workspace: { ...target.workspace!, conversationId: 'new-conversation' } });
  await act(async () => mocks.handlers.get('exec://loop-run-changed')?.({ runId: 'run-2' }));
  expect(openWorkspace).not.toHaveBeenCalled();
  const open = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Open workspace')!;
  await act(async () => open.click());
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('thread-1', 'new-conversation');
});

test('a repeated click and an uncertain retry retain one request ID', async () => {
  mocks.resume.mockRejectedValueOnce(new Error('offline'));
  await render(); await answer();
  await act(async () => { resumeButton().click(); resumeButton().click(); });
  expect(mocks.resume).toHaveBeenCalledTimes(1);
  expect(host.querySelector('textarea')!.disabled).toBe(true);
  await start();
  expect(mocks.resume.mock.calls[0]![2]).toBe(mocks.resume.mock.calls[1]![2]);
});

test('a resume that pauses again links to the new Run without opening its workspace', async () => {
  target = resumedPage({ run: { ...resumedPage().run, phase: 'settled', outcome: 'failed' }, pause: { ...runPage().pause!, question: null, awaitingInput: false, title: 'Git host unreachable' } });
  await render(); await answer(); await start();
  expect(host.textContent).toContain('Git host unreachable');
  const button = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Open run')!;
  await act(async () => button.click());
  expect(openRun).toHaveBeenCalledWith('loop-1', 'run-2');
  expect(openWorkspace).not.toHaveBeenCalled();
});
