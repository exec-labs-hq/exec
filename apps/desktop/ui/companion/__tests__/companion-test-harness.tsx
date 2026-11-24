import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, vi } from 'vitest';
import { MENU_EXIT_MS } from '../../features/voice/runtime/useCompanionMenu.js';
import type { CompanionCorner, CompanionDragFeedback, CompanionState } from '../../platform/tauri/companion.js';
import { CompanionApp } from '../CompanionApp.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const hoisted = vi.hoisted(() => ({
  initial: null as unknown,
  calls: [] as string[],
  dismiss: null as (() => void) | null,
  push: null as ((state: CompanionState | null) => void) | null,
  corner: null as ((corner: CompanionCorner) => void) | null,
  drag: null as ((feedback: CompanionDragFeedback) => void) | null,
  pull: vi.fn(async () => null as unknown),
  act: vi.fn(async (_action: string) => undefined),
  menu: vi.fn(async (_extra: number) => 'above' as 'above' | 'below'),
  side: vi.fn(async (_extra: number) => 'above' as 'above' | 'below'),
  choose: vi.fn(async (_kind: string, _id: string) => undefined),
}));
export const native = hoisted;

vi.mock('../../platform/tauri/companion.js', () => ({
  companionCorner: async () => 'bottom-right' as const,
  companionDrag: async () => undefined,
  companionDragFeedback: async () => ({ revision: 0, dragging: false }),
  onCompanionCorner: async (handler: (corner: CompanionCorner) => void) => {
    hoisted.corner = handler;
    return () => { if (hoisted.corner === handler) hoisted.corner = null; };
  },
  onCompanionDragFeedback: async (handler: (feedback: CompanionDragFeedback) => void) => {
    hoisted.drag = handler;
    return () => { if (hoisted.drag === handler) hoisted.drag = null; };
  },
  companionState: () => hoisted.pull(),
  companionAct: hoisted.act,
  companionMenu: (extra: number) => {
    hoisted.calls.push(`menu ${extra}`);
    return hoisted.menu(extra);
  },
  companionMenuSide: (extra: number) => {
    hoisted.calls.push(`side ${extra}`);
    return hoisted.side(extra);
  },
  companionChoose: hoisted.choose,
  onCompanionDismiss: async (handler: () => void) => {
    hoisted.dismiss = handler;
    return () => { if (hoisted.dismiss === handler) hoisted.dismiss = null; };
  },
  onCompanionState: async (handler: (state: CompanionState | null) => void) => {
    hoisted.push = handler;
    return () => { if (hoisted.push === handler) hoisted.push = null; };
  },
}));

export const MENU_HEIGHT = 132;
export const live: CompanionState = { sessionState: 'speaking', muted: false, destination: 'vox - Codex' };
const ladder = [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }];
export const rich: CompanionState = {
  ...live,
  destination: 'Research',
  choices: [{ id: 'personal:research', name: 'Research', kind: 'bot' }, { id: 'project:1', name: 'vox' }, { id: 'project:2', name: 'api' }],
  selected: 'personal:research',
  agent: { harnessId: 'codex', harnessName: 'Codex' },
  agents: [{ id: 'codex', name: 'Codex' }, { id: 'pi', name: 'Pi' }],
  models: [{ id: 'm1', name: 'GPT One', isDefault: true, efforts: ladder }, { id: 'm2', name: 'GPT Two' }],
  model: 'm1',
  effort: 'low',
};

const observers: Array<() => void> = [];
export class FakeResizeObserver {
  constructor(callback: () => void) { observers.push(callback); }
  observe(): void {}
  disconnect(): void {}
}

export function setupCompanionMenuHarness() {
  let height = MENU_HEIGHT;
  let currentHost!: HTMLDivElement;
  let root!: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    native.initial = null;
    native.calls = [];
    native.dismiss = null;
    native.push = null;
    native.corner = null;
    native.drag = null;
    native.pull.mockImplementation(async () => native.initial);
    native.menu.mockImplementation(async () => 'above');
    native.side.mockImplementation(async () => 'above');
    height = MENU_HEIGHT;
    observers.length = 0;
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    // No layout engine here: the menu says how tall it is, as a browser would.
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => height });
    currentHost = document.createElement('div');
    document.body.append(currentHost);
    root = createRoot(currentHost);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    currentHost.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
  });

  const settle = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
  const fade = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(MENU_EXIT_MS + 1); }); };
  const mount = async (): Promise<void> => {
    await act(async () => { root.render(<CompanionApp />); });
    await act(async () => { await Promise.resolve(); });
  };
  const click = async (element: Element | null | undefined): Promise<void> => {
    await act(async () => { if (element instanceof HTMLElement) element.click(); });
    await settle();
  };
  const press = (id: string): Promise<void> => click(currentHost.querySelector(`[data-testid=${id}]`));
  const down = async (target: EventTarget): Promise<void> => {
    await act(async () => { target.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    await settle();
  };
  const menu = (): HTMLElement | null => currentHost.querySelector('[data-companion-menu]');
  const shown = (): boolean => menu()?.classList.contains('menu-pop') === true;
  const rows = (): string[] => [...currentHost.querySelectorAll('[role=option]')].map((row) => row.textContent ?? '');
  const setMenuHeight = (next: number): void => { height = next; };
  const notifyResize = async (): Promise<void> => {
    await act(async () => { observers.forEach((callback) => callback()); });
    await settle();
  };

  return {
    get host(): HTMLDivElement { return currentHost; },
    mount, settle, fade, click, press, down, menu, shown, rows, setMenuHeight, notifyResize,
  };
}
