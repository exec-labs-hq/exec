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


test('pressing the button again while the menu fades out brings it back at once, without hiding it to measure again', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  expect(shown()).toBe(true);
  native.calls = [];
  await press('model-picker');
  expect(menu()?.getAttribute('data-closing')).toBe('true');
  await press('model-picker');
  expect(shown()).toBe(true);
  expect(menu()?.getAttribute('data-closing')).toBe('false');
  await fade();
  // The window was never given back, so it is not asked again either.
  expect(native.calls).toEqual([]);
  expect(shown()).toBe(true);
});

test('pressing the button again while the window is already shrinking measures the menu again instead of leaving it invisible', async () => {
  native.initial = rich;
  await mount();
  await press('model-picker');
  let finish: (() => void) | undefined;
  native.menu.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve('above'); }));
  await press('model-picker');
  await fade();
  expect(native.calls.at(-1)).toBe('menu 0');
  await press('model-picker');
  finish?.();
  await settle();
  expect(shown()).toBe(true);
  expect(native.calls.at(-1)).toBe(`menu ${MENU_HEIGHT + MENU_ROOM_PAD}`);
});
