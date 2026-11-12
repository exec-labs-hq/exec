import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MENU_EXIT_MS, MENU_ROOM_PAD } from '../../features/voice/runtime/useCompanionMenu.js';
import type { CompanionState } from '../../platform/tauri/companion.js';
import { CompanionApp } from '../CompanionApp.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  initial: null as unknown,
  calls: [] as string[],
  dismiss: null as (() => void) | null,
  push: null as ((state: CompanionState | null) => void) | null,
  menu: vi.fn(async (_extra: number) => 'above' as 'above' | 'below'),
  side: vi.fn(async (_extra: number) => 'above' as 'above' | 'below'),
  choose: vi.fn(async (_kind: string, _id: string) => undefined),
}));
vi.mock('../../platform/tauri/companion.js', () => ({
  companionState: async () => native.initial,
  companionAct: async () => undefined,
  companionMenu: (extra: number) => { native.calls.push(`menu ${extra}`); return native.menu(extra); },
  companionMenuSide: (extra: number) => { native.calls.push(`side ${extra}`); return native.side(extra); },
  companionChoose: native.choose,
  onCompanionDismiss: async (handler: () => void) => { native.dismiss = handler; return () => { native.dismiss = null; }; },
  onCompanionState: async (handler: (state: CompanionState | null) => void) => { native.push = handler; return () => undefined; },
}));

const live: CompanionState = { sessionState: 'speaking', muted: false, destination: 'vox - Codex' };
const MENU_HEIGHT = 132;
let height = MENU_HEIGHT;
const observers: Array<() => void> = [];
class FakeResizeObserver {
  constructor(callback: () => void) { observers.push(callback); }
  observe(): void {}
  disconnect(): void {}
}
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  native.initial = null;
  native.calls = [];
  native.menu.mockImplementation(async () => 'above');
  native.side.mockImplementation(async () => 'above');
  height = MENU_HEIGHT;
  observers.length = 0;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  // No layout engine here: the menu says how tall it is, as a browser would.
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => height });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight;
});

const mount = async (): Promise<void> => { await act(async () => { root.render(<CompanionApp />); }); await act(async () => { await Promise.resolve(); }); };
const settle = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
const fade = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(MENU_EXIT_MS + 1); }); };
const click = async (element: Element | null | undefined): Promise<void> => { await act(async () => { (element as HTMLElement | null | undefined)?.click(); }); await settle(); };
const press = (id: string): Promise<void> => click(host.querySelector(`[data-testid=${id}]`));
const menu = (): HTMLElement | null => host.querySelector('[data-companion-menu]');
const shown = (): boolean => menu()?.classList.contains('menu-pop') === true;
const rows = (): string[] => [...host.querySelectorAll('[role=option]')].map((row) => row.textContent ?? '');

const ladder = [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }];
const rich: CompanionState = {
  ...live,
  destination: 'Tasks',
  choices: [{ id: 'tasks', name: 'Tasks' }, { id: 'project:1', name: 'vox' }, { id: 'project:2', name: 'api' }],
  selected: 'tasks',
  agent: { harnessId: 'codex', harnessName: 'Codex' },
  agents: [{ id: 'codex', name: 'Codex' }, { id: 'pi', name: 'Pi' }],
  models: [{ id: 'm1', name: 'GPT One', isDefault: true, efforts: ladder }, { id: 'm2', name: 'GPT Two' }],
  model: 'm1',
  effort: 'low',
};

test('with things to choose, the destination, agent and model are buttons and no menu is open until one is pressed', async () => {
  native.initial = rich;
  await mount();
  for (const id of ['destination-picker', 'agent-picker', 'model-picker']) {
    expect(host.querySelector(`[data-testid=${id}]`)?.getAttribute('aria-expanded')).toBe('false');
  }
  expect(menu()).toBeNull();
  expect(native.calls).toEqual([]);
});

test('pressing one asks which side has room, then makes room for exactly the menu, and only then shows it', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  expect(native.calls).toEqual([`side ${MENU_HEIGHT + MENU_ROOM_PAD}`, `menu ${MENU_HEIGHT + MENU_ROOM_PAD}`]);
  expect(shown()).toBe(true);
  expect(rows()).toEqual(['Tasks', 'vox', 'api']);
  expect(host.querySelector('[role=option][aria-selected=true]')?.textContent).toBe('Tasks');
  expect(host.querySelector('[data-testid=destination-picker]')?.getAttribute('aria-expanded')).toBe('true');
});

test('the menu stays out of sight until the window has room for it', async () => {
  native.initial = rich;
  let grow: (side: 'above' | 'below') => void = () => undefined;
  native.menu.mockImplementation(() => new Promise((resolve) => { grow = resolve; }));
  await mount();
  await press('destination-picker');
  expect(menu()).not.toBeNull();
  expect(shown()).toBe(false);
  expect(menu()?.className).toContain('invisible');
  await act(async () => { grow('above'); await Promise.resolve(); });
  expect(shown()).toBe(true);
});

test('the pill is laid out for the side before the window grows, so it does not move: bottom when the menu is above, top when below', async () => {
  native.initial = rich;
  let layout = '';
  native.menu.mockImplementation(async () => { layout = (host.firstElementChild as HTMLElement).className; return 'above'; });
  await mount();
  const root1 = (): string => (host.firstElementChild as HTMLElement).className;
  expect(root1()).toContain('justify-center');
  await press('destination-picker');
  expect(layout).toContain('justify-end');
  expect(menu()?.getAttribute('data-side')).toBe('above');
  expect(menu()?.className).toContain('bottom-full');
  await press('destination-picker');
  await fade();
  native.side.mockResolvedValueOnce('below');
  await press('destination-picker');
  expect(root1()).toContain('justify-start');
  expect(menu()?.getAttribute('data-side')).toBe('below');
  expect(menu()?.className).toContain('top-full');
});

test('pressing the same button again closes it with a fade, and the room is given back after the fade, not before', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  native.calls = [];
  await press('destination-picker');
  expect(menu()?.getAttribute('data-closing')).toBe('true');
  expect(native.calls).toEqual([]);
  await fade();
  expect(menu()).toBeNull();
  expect(native.calls).toEqual(['menu 0']);
});

test('pressing another menu button swaps the menus: only one is ever shown, and it is measured for its own size', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  height = 90;
  await press('agent-picker');
  expect(host.querySelectorAll('[data-companion-menu]')).toHaveLength(1);
  expect(host.querySelector('[role=listbox]')?.getAttribute('aria-label')).toBe('Choose coding agent');
  expect(native.calls.at(-1)).toBe(`menu ${90 + MENU_ROOM_PAD}`);
  expect(host.querySelector('[data-testid=destination-picker]')?.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-testid=agent-picker]')?.getAttribute('aria-expanded')).toBe('true');
});

test('each menu hangs from its own side: places from the left, the agent and model from the right', async () => {
  native.initial = rich;
  await mount();
  await press('destination-picker');
  expect(menu()?.className).toContain('left-0');
  await press('agent-picker');
  expect(menu()?.className).toContain('right-0');
  await press('model-picker');
  expect(menu()?.className).toContain('right-0');
});

test('the agent menu is the prompt box\'s own list: Chat and Terminal sections, the current one marked, no settings footer', async () => {
  native.initial = {
    ...rich,
    agents: [
      { id: 'codex', name: 'Codex' },
      { id: 'pi', name: 'Pi' },
      { id: 'terminal:curated:antigravity', name: 'Antigravity' },
    ],
  };
  await mount();
  await press('agent-picker');
  expect(rows()).toEqual(['CodexSelected', 'Pi', 'Antigravity']);
  expect(host.textContent).toContain('Chat');
  expect(host.textContent).toContain('Terminal');
  expect(host.textContent).not.toContain('Manage agents');
  await click([...host.querySelectorAll('[role=option]')].find((row) => row.textContent === 'Antigravity'));
  expect(native.choose).toHaveBeenCalledWith('agent', 'terminal:curated:antigravity');
});

test('picking an agent tells the shell, closes the menu like the prompt box does, and gives the room back', async () => {
  native.initial = rich;
  await mount();
  await press('agent-picker');
  await click([...host.querySelectorAll('[role=option]')].find((row) => row.textContent === 'Pi'));
  expect(native.choose).toHaveBeenCalledWith('agent', 'pi');
  await fade();
  expect(menu()).toBeNull();
  expect(native.calls.at(-1)).toBe('menu 0');
});

test('the model button opens the prompt box\'s effort popover first, with the model and effort named and the meter', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  const dialog = host.querySelector('[role=dialog]');
  expect(dialog?.textContent).toContain('GPT One');
  expect(dialog?.querySelector('[role=slider]')).not.toBeNull();
  expect(host.querySelector('[role=listbox]')).toBeNull();
});

test('the popover\'s heading leads on to the list of models, and picking one tells the shell and closes', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  await click(host.querySelector('[role=dialog] button[title="Choose model"]'));
  expect(rows().join('|')).toContain('GPT One');
  expect(rows().join('|')).toContain('GPT Two');
  expect(host.querySelector('[role=option][aria-selected=true]')?.textContent).toContain('GPT One');
  await click([...host.querySelectorAll('[role=option]')].find((row) => row.textContent?.includes('GPT Two')));
  expect(native.choose).toHaveBeenCalledWith('model', 'm2');
  await fade();
  expect(menu()).toBeNull();
});

test('a model with no effort ladder goes straight to the list of models', async () => {
  native.initial = { ...rich, model: 'm2', effort: undefined };
  await mount();
  await press('model-picker');
  expect(host.querySelector('[role=dialog]')).toBeNull();
  expect(host.querySelector('[role=listbox]')?.getAttribute('aria-label')).toBe('Choose model');
});

test('picking an effort tells the shell and leaves the menu open, because the meter is still being used', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  const slider = host.querySelector('[role=slider]') as HTMLElement;
  await act(async () => { slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(native.choose).toHaveBeenCalledWith('effort', 'high');
  expect(menu()?.getAttribute('data-closing')).toBe('false');
});

test('a menu that changes size while open is resized in place, not closed and reopened', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  native.calls = [];
  height = 200;
  await click(host.querySelector('[role=dialog] button[title="Choose model"]'));
  await act(async () => { observers.forEach((callback) => callback()); });
  await settle();
  expect(native.calls).toEqual([`side ${200 + MENU_ROOM_PAD}`, `menu ${200 + MENU_ROOM_PAD}`]);
  expect(shown()).toBe(true);
});

test('with one place, one agent and no models there is nothing to choose, so no button opens anything', async () => {
  native.initial = { ...live, choices: [{ id: 'tasks', name: 'Tasks' }], selected: 'tasks', agent: { harnessId: 'codex', harnessName: 'Codex' }, agents: [{ id: 'codex', name: 'Codex' }] };
  await mount();
  for (const id of ['destination-picker', 'agent-picker', 'model-picker']) expect(host.querySelector(`[data-testid=${id}]`)).toBeNull();
  expect(host.querySelector('[data-testid=agent-icons]')).not.toBeNull();
});

test('a model button needs a current model: models without one offer no button', async () => {
  native.initial = { ...rich, model: undefined, effort: undefined };
  await mount();
  expect(host.querySelector('[data-testid=model-picker]')).toBeNull();
});

test('if the shell cannot make room, the menu does not stay half open', async () => {
  native.initial = rich;
  native.menu.mockRejectedValue(new Error('no'));
  await mount();
  await press('destination-picker');
  expect(menu()).toBeNull();
  expect(host.querySelector('[data-testid=destination-picker]')?.getAttribute('aria-expanded')).toBe('false');
});

test('the effort meter follows the pointer at once, before the Console has sent the new rung back', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  const slider = (): HTMLElement => host.querySelector('[role=slider]') as HTMLElement;
  expect(slider().getAttribute('aria-valuenow')).toBe('0');
  await act(async () => { slider().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(slider().getAttribute('aria-valuenow')).toBe('1');
  // The Console later sends the same rung back: nothing jumps.
  await act(async () => { native.push?.({ ...rich, effort: 'high' }); });
  expect(slider().getAttribute('aria-valuenow')).toBe('1');
  // And if it sends another (the effort was changed elsewhere), the meter follows it.
  await act(async () => { native.push?.({ ...rich, effort: 'low' }); });
  expect(slider().getAttribute('aria-valuenow')).toBe('0');
});
