import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CompanionState } from '../../platform/tauri/companion.js';
import { CompanionApp, PILL_EXIT_MS } from '../CompanionApp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  initial: null as unknown,
  pull: vi.fn(async () => null as unknown),
  push: null as ((state: CompanionState | null) => void) | null,
  act: vi.fn(async (_action: string) => undefined),
  menu: vi.fn(async (_extra: number) => 'above' as 'above' | 'below'),
  side: vi.fn(async (_extra: number) => 'above' as 'above' | 'below'),
  choose: vi.fn(async (_kind: string, _id: string) => undefined),
  drag: null as ((feedback: { revision: number; dragging: boolean }) => void) | null,
}));
vi.mock('../../platform/tauri/companion.js', () => ({
  companionCorner: async () => 'bottom-right',
  companionDrag: async () => undefined,
  companionDragFeedback: async () => ({ revision: 0, dragging: false }),
  onCompanionDragFeedback: async (handler: (feedback: { revision: number; dragging: boolean }) => void) => { native.drag = handler; return () => { native.drag = null; }; },
  onCompanionCorner: async () => () => undefined,
  companionState: () => native.pull(),
  companionAct: native.act,
  companionMenu: native.menu,
  companionMenuSide: native.side,
  companionChoose: native.choose,
  onCompanionDismiss: async () => () => undefined,
  onCompanionState: async (handler: (state: CompanionState | null) => void) => { native.push = handler; return () => undefined; },
}));

const live: CompanionState = { sessionState: 'speaking', muted: false, destination: 'vox - Codex' };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { vi.clearAllMocks(); native.initial = null; native.pull.mockImplementation(async () => native.initial); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const mount = async (): Promise<void> => { await act(async () => { root.render(<CompanionApp />); }); await act(async () => { await Promise.resolve(); }); };
const press = async (name: string): Promise<void> => {
  const found = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith(name));
  await act(async () => { found?.click(); });
};

test('nothing is drawn until the Console has said there is a call', async () => {
  await mount();
  expect(host.querySelector('[role=group]')).toBeNull();
});

test('configuration feedback from native state reaches the floating call without losing its engine', async () => {
  const agent = {harnessId:'codex',harnessName:'Codex',modelId:'gpt-6.2',modelName:'GPT-6.2'};
  native.initial = {...live,agent,configurationPending:true};
  await mount();
  expect(host.querySelector('[role=status]')?.textContent).toBe('Changing agent...');
  expect(host.querySelector('[data-testid=model-label]')?.getAttribute('aria-label')).toContain('GPT-6.2');
  await act(async () => native.push?.({...live,agent,configurationError:'Connect the agent in Settings.'}));
  expect(host.querySelector('[role=status]')?.textContent).toBe("Couldn't change agent");
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain('Connect the agent in Settings.');
});

test('native drag feedback follows the same window from idle tab to live controls and clears on release', async () => {
  await mount();
  await act(async () => native.drag?.({ revision: 3, dragging: true }));
  expect(host.querySelector('.voice-launcher')?.getAttribute('data-dragging')).toBe('true');
  await act(async () => native.push?.(live));
  expect(host.querySelector('[role=group]')?.getAttribute('data-dragging')).toBe('true');
  expect(host.querySelector('[role=status]')?.textContent).toBe('Speaking');
  await act(async () => native.drag?.({ revision: 4, dragging: false }));
  expect(host.querySelector('[role=group]')?.getAttribute('data-dragging')).toBe('false');
});

test('the idle launcher starts voice once while admission is pending', async () => {
  await mount();
  const launcher = host.querySelector<HTMLButtonElement>('button[aria-label="Start voice"]');
  expect(launcher).not.toBeNull();
  await act(async () => { launcher?.click(); launcher?.click(); });
  expect(native.act.mock.calls).toEqual([['start_voice']]);
  expect(host.querySelector('button[aria-label="Starting voice"]')?.hasAttribute('disabled')).toBe(true);
  await act(async () => { native.push?.(live); });
  expect(host.querySelector('button[aria-label="Start voice"]')).toBeNull();
  expect(host.querySelector('[role=status]')?.textContent).toBe('Speaking');
});

test('an idle start that fails or never produces call state remains retryable', async () => {
  vi.useFakeTimers();
  try {
    native.act.mockRejectedValueOnce(new Error('unavailable'));
    await mount();
    await press('Start voice');
    expect(host.querySelector('[role=status]')?.textContent).toContain("Couldn't start voice");
    await press('Start voice');
    expect(native.act).toHaveBeenCalledTimes(2);
    expect(host.querySelector('button[aria-label="Starting voice"]')?.hasAttribute('disabled')).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(host.querySelector('button[aria-label="Start voice"]')?.hasAttribute('disabled')).toBe(false);
    await press('Start voice');
    expect(native.act).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

test('an idle state pushed while starting immediately unlocks the launcher without waiting for the timeout', async () => {
  await mount();
  await press('Start voice');
  expect(host.querySelector('button[aria-label="Starting voice"]')?.hasAttribute('disabled')).toBe(true);
  await act(async () => { native.push?.(null); });
  expect(host.querySelector('button[aria-label="Start voice"]')?.hasAttribute('disabled')).toBe(false);
  expect(host.querySelector('[role=status]')?.textContent).toContain("Couldn't start voice");
  await press('Start voice');
  expect(native.act).toHaveBeenCalledTimes(2);
});

test('a window that opens after the change still draws the current call', async () => {
  native.initial = live;
  await mount();
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain('vox - Codex');
  expect(host.querySelector('[role=status]')?.textContent).toBe('Speaking');
  // A background WebKit animation clock must never gate visibility of microphone controls.
  expect(host.querySelector('.pill-in')).toBeNull();
});

const fadeOut = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(PILL_EXIT_MS + 1); }); };

test('a later change replaces what is drawn, and a hide fades it out and then removes it', async () => {
  vi.useFakeTimers();
  await mount();
  await act(async () => { native.push?.(live); });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Speaking');
  await act(async () => { native.push?.({ ...live, muted: true }); });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Muted');
  expect(host.querySelector('[role=group]')).not.toBeNull();
  await act(async () => { native.push?.(null); });
  // Still drawn, as it was, while it fades, and not pressable.
  expect(host.querySelector('.pill-out [role=group]')).not.toBeNull();
  expect(host.querySelector('[role=status]')?.textContent).toBe('Muted');
  await fadeOut();
  expect(host.querySelector('[role=group]')).toBeNull();
  vi.useRealTimers();
});

test('a call that comes back while the pill is fading is drawn again and is not removed afterwards', async () => {
  vi.useFakeTimers();
  await mount();
  await act(async () => { native.push?.(live); });
  await act(async () => { native.push?.(null); });
  await act(async () => { await vi.advanceTimersByTimeAsync(PILL_EXIT_MS / 2); });
  await act(async () => { native.push?.({ ...live, muted: true }); });
  expect(host.querySelector('.pill-out')).toBeNull();
  await fadeOut();
  expect(host.querySelector('[role=status]')?.textContent).toBe('Muted');
  vi.useRealTimers();
});

test('a late answer to the first question never overwrites a newer change', async () => {
  let answer: (state: CompanionState | null) => void = () => undefined;
  native.initial = new Promise((resolve) => { answer = resolve; });
  await mount();
  await act(async () => { native.push?.({ ...live, muted: true }); });
  await act(async () => { answer(live); await Promise.resolve(); });
  expect(host.querySelector('[role=status]')?.textContent).toBe('Muted');
});

test('a late first answer never brings back a call the Console already hid', async () => {
  vi.useFakeTimers();
  let answer: (state: CompanionState | null) => void = () => undefined;
  native.initial = new Promise((resolve) => { answer = resolve; });
  await mount();
  await act(async () => { native.push?.(live); });
  await act(async () => { native.push?.(null); });
  await act(async () => { answer(live); await Promise.resolve(); });
  await fadeOut();
  expect(host.querySelector('[role=group]')).toBeNull();
  vi.useRealTimers();
});

test('a slow answer to an earlier question never rolls back a newer event, and nothing polls', async () => {
  vi.useFakeTimers();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  try {
    const ready: CompanionState = { ...live, sessionState: 'idle' };
    const answers: Array<(state: CompanionState | null) => void> = [];
    native.pull.mockImplementation(() => new Promise((resolve) => { answers.push(resolve); }));
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    await act(async () => { native.push?.({ ...live, sessionState: 'thinking' }); });
    await act(async () => { answers.forEach((answer) => answer(ready)); await Promise.resolve(); });
    expect(host.querySelector('[role=status]')?.textContent).toBe('Working');
    expect(native.pull).toHaveBeenCalledTimes(1);
  } finally {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.useRealTimers();
  }
});

test('the pill body opens Exec and controls send only their own actions to the Console', async () => {
  native.initial = live;
  await mount();
  await press('Open Exec');
  await press('Mute microphone');
  await press('End call');
  expect(native.act.mock.calls.map(([action]) => action)).toEqual(['open_console', 'mute', 'end']);
});

test('a failed end shows a compact status and retry control on the floating pill', async () => {
  native.initial = { ...live, endFailed: true };
  await mount();
  expect(host.querySelector('[role=status]')?.textContent).toBe('End failed');
  expect(host.querySelector('[role=group]')?.getAttribute('aria-label')).toContain("Couldn't end the call");
  await press('Retry ending call');
  expect(native.act).toHaveBeenCalledWith('end');
});

test('the agent icons follow the payload, change with it and disappear when absent', async () => {
  const icons = (): string | null | undefined => host.querySelector('[data-testid=agent-icons]')?.getAttribute('aria-label');
  await mount();
  await act(async () => { native.push?.(live); });
  expect(icons()).toBeUndefined();
  await act(async () => { native.push?.({ ...live, agent: { harnessId: 'codex', harnessName: 'Codex', modelId: 'gpt-5', modelName: 'GPT-5' } }); });
  expect(icons()).toBe('Agent: Codex, GPT-5');
  await act(async () => { native.push?.({ ...live, agent: { harnessId: 'pi', harnessName: 'Pi' } }); });
  expect(icons()).toBe('Agent: Pi');
  await act(async () => { native.push?.(live); });
  expect(icons()).toBeUndefined();
});

test.each([
  { id: 'terminal:curated:antigravity', name: 'AGY (Terminal)' },
  { id: 'pi', name: 'Pi' },
])('floating call can select its only offered agent with no current identity: $name', async (only) => {
  native.initial = { ...live, agent: undefined, agents: [only] };
  await mount();
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid=agent-picker]');
  expect(trigger).not.toBeNull();
  await act(async () => { trigger?.click(); });
  const option = host.querySelector<HTMLButtonElement>('[role=option]');
  expect(option?.textContent).toContain(only.name);
  option?.focus();
  await act(async () => { option?.click(); });
  expect(native.choose).toHaveBeenCalledWith('agent', only.id);
  expect(document.activeElement).toBe(trigger);
});

test('Escape closes the floating agent picker and returns focus to its trigger', async () => {
  native.initial = { ...live, agents: [{ id: 'codex', name: 'Codex' }, { id: 'terminal:managed:codex', name: 'Codex' }] };
  await mount();
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid=agent-picker]')!;
  await act(async () => trigger.click());
  const option = host.querySelector<HTMLButtonElement>('[role=option]')!;
  option.focus();
  await act(async () => option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
});
