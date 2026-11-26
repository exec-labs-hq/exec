import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WorkspaceTabStrip, type WorkspaceTabStripProps } from '../WorkspaceTabStrip.js';
import type { BrowserWorkspaceTab, CanvasWorkspaceTab, ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

vi.mock('../../files/model/material-icons.js', () => ({
  loadIconManifest: vi.fn().mockResolvedValue(null),
  fileIconName: vi.fn(), iconUrl: vi.fn(),
}));
vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ items: [], status: 'ready' }),
  rememberLastChatAgent: vi.fn(), useLastChatAgentId: () => null, HarnessIcon: () => null,
}));
vi.mock('../../../terminal/public.js', () => ({
  useTerminalAgentCatalog: () => ({ items: [], status: 'ready' }),
  launchableTerminalAgents: () => [],
}));

const canvas = (id: string): CanvasWorkspaceTab => ({ id, kind: 'canvas', title: id,
  projectId: `project-${id}`, slug: id, threadId: 'thread-1', pageId: null });
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

function props(overrides: Partial<WorkspaceTabStripProps> = {}): WorkspaceTabStripProps {
  return {
    tabs: [canvas('Landing'), canvas('Checkout')], activeId: 'Landing',
    onActivate: vi.fn(), onClose: vi.fn(), onRename: vi.fn(), onTogglePin: vi.fn(), onSplit: vi.fn(),
    onNewTerminal: vi.fn(), onNewMarkdown: vi.fn(), onNewBrowser: vi.fn(), onNewCanvas: vi.fn(),
    onNewHarnessChat: vi.fn(), onNewTerminalAgent: vi.fn(), onManageAgents: vi.fn(),
    ...overrides,
  };
}
function button(label: string) {
  return document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
}

test('all canvases remain visible and a canvas-only split shows no create button', async () => {
  const value = props({ allowNewChat: false });
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  expect([...host.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['Landing', 'Checkout']);
  expect(button('Landing, canvas').getAttribute('aria-selected')).toBe('true');
  expect(document.body.querySelector('button[aria-label="New canvas"]')).toBeNull();
  expect(document.body.querySelector('button[aria-label="New workspace tab"]')).toBeNull();
});

test('worker and browser workspace tabs stay quiet and keep selection, focus, and close controls', async () => {
  const worker: ChatWorkspaceTab = {
    id: 'worker', kind: 'chat', title: 'Worker', sessionId: 'worker-session',
    threadId: 'thread-1', harnessId: null, selectedModelId: null, revealed: true,
    delegation: { workerId: 'worker-1', roleName: 'Designer' },
  };
  const browser: BrowserWorkspaceTab = {
    id: 'browser', kind: 'browser', title: 'Browser', webviewLabel: 'browser-1', url: 'about:blank',
  };
  const value = props({ tabs: [worker, browser], activeId: worker.id });
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs).toHaveLength(2);
  for (const tab of tabs) {
    expect(tab.classList.contains('interactive-surface')).toBe(false);
    expect([...tab.classList].some(name => name.startsWith('hover:'))).toBe(false);
    expect([...tab.classList].some(name => name.startsWith('focus-visible:ring-'))).toBe(false);
    expect(tab.classList.contains('focus-visible:bg-accent')).toBe(true);
  }
  expect(button('Worker, chat').getAttribute('aria-selected')).toBe('true');
  await act(async () => button('Browser, file').click());
  expect(value.onActivate).toHaveBeenCalledWith(browser.id);
  const close = button('Close Browser');
  expect(close.classList.contains('interactive-surface')).toBe(true);
  await act(async () => close.click());
  expect(value.onClose).toHaveBeenCalledWith(browser.id);
});

test('Canvas strip selection, roving focus and close retain existing callbacks', async () => {
  const value = props();
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  await act(async () => button('Checkout, canvas').click());
  expect(value.onActivate).toHaveBeenCalledWith('Checkout');
  await act(async () => button('Landing, canvas').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(document.activeElement).toBe(button('Checkout, canvas'));
  await act(async () => button('Close Checkout').click());
  expect(value.onClose).toHaveBeenCalledWith('Checkout');
});

test('primary New menu offers exactly one New canvas row, below browser', async () => {
  const value = props();
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  const plus = button('New workspace tab');
  vi.spyOn(plus, 'getBoundingClientRect').mockReturnValue({
    right: 144, bottom: 40, x: 120, y: 16, width: 24, height: 24,
    left: 120, top: 16, toJSON() { return {}; },
  });
  await act(async () => plus.click());
  const rows = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  expect(rows.slice(0, 3).map(row => row.textContent)).toEqual(['New markdown', 'New browser', 'New canvas']);
  expect(rows.some(row => /open canvas/i.test(row.textContent ?? ''))).toBe(false);
  await act(async () => rows.find(row => row.textContent === 'New canvas')!.click());
  expect(value.onNewCanvas).toHaveBeenCalledOnce();
  expect(document.body.querySelector('[role="menu"]')).toBeNull();
});

test('primary New canvas invokes its Canvas owner rather than ordinary chat creation', async () => {
  const value = props();
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  await act(async () => button('New workspace tab').click());
  const row = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === 'New canvas')!;
  await act(async () => row.click());
  expect(value.onNewCanvas).toHaveBeenCalledOnce();
  expect(value.onNewHarnessChat).not.toHaveBeenCalled();
});

test('New editor is offered only to an owner that can open the editor, and opens it', async () => {
  const without = props();
  await act(async () => root.render(<WorkspaceTabStrip {...without} />));
  await act(async () => button('New workspace tab').click());
  expect([...document.body.querySelectorAll('[role="menuitem"]')].some(item => item.textContent === 'New editor')).toBe(false);
  await act(async () => root.unmount());
  root = createRoot(host);

  const value = props({ onNewEditor: vi.fn() });
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  await act(async () => button('New workspace tab').click());
  const row = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === 'New editor')!;
  await act(async () => row.click());
  expect(value.onNewEditor).toHaveBeenCalledOnce();
  expect(value.onNewCanvas).not.toHaveBeenCalled();
});

test('a video editor tab is named as one, apart from the canvases beside it', async () => {
  const video: CanvasWorkspaceTab = { ...canvas('Promo'), surface: 'editor' };
  const value = props({ tabs: [video, canvas('Landing')], activeId: video.id });
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  expect(button('Promo, video editor')).not.toBeNull();
  expect(button('Landing, canvas')).not.toBeNull();
});

test('reopening New workspace tab after using Agents submenu and resizing does not strand Agents menu at top-left (2px, 8px)', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1508 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 859 });
  const value = props();
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  const plus = button('New workspace tab');
  vi.spyOn(plus, 'getBoundingClientRect').mockReturnValue(new DOMRect(1168, 12, 24, 24));

  // 1. Open the primary menu and open the Agents submenu.
  await act(async () => plus.click());
  const firstAgentsRow = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(item => item.textContent === 'Agents')!;
  vi.spyOn(firstAgentsRow, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.isConnected ? new DOMRect(944, 200, 248, 32) : new DOMRect(0, 0, 0, 0);
  });
  await act(async () => {
    firstAgentsRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  const firstSubmenu = document.body.querySelector<HTMLDivElement>('[role="menu"][aria-label="Agents"]');
  expect(firstSubmenu).not.toBeNull();

  // 2. Invoke an action inside the Agents submenu (which dismisses the menu), then resize window while closed.
  const manageRow = [...firstSubmenu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(item => /manage agents|set up a coding agent/i.test(item.textContent ?? ''))!;
  await act(async () => manageRow.click());
  expect(document.body.querySelector('[role="menu"]')).toBeNull();
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
  });

  // 3. Reopen the New workspace tab menu: the Agents submenu must not auto-open or jump to (2px, 8px).
  await act(async () => plus.click());
  expect(document.body.querySelector('[role="menu"][aria-label="New workspace tab"]')).not.toBeNull();
  expect(document.body.querySelector('[role="menu"][aria-label="Agents"]')).toBeNull();

  // 4. Opening Agents again anchors next to the Agents row, never at top-left (2px, 8px).
  const reopenedAgentsRow = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(item => item.textContent === 'Agents')!;
  vi.spyOn(reopenedAgentsRow, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.isConnected ? new DOMRect(944, 200, 248, 32) : new DOMRect(0, 0, 0, 0);
  });
  await act(async () => {
    reopenedAgentsRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  const reopenedSubmenu = document.body.querySelector<HTMLDivElement>('[role="menu"][aria-label="Agents"]')!;
  expect(reopenedSubmenu).not.toBeNull();
  expect(reopenedSubmenu.style.left).toBe('1194px');
  expect(reopenedSubmenu.style.top).toBe('196px');
});

test('dismissing menu while Agents submenu is open resets submenu and falls back to target when row rect is zero', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1508 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 859 });
  const value = props();
  await act(async () => root.render(<WorkspaceTabStrip {...value} />));
  const plus = button('New workspace tab');
  vi.spyOn(plus, 'getBoundingClientRect').mockReturnValue(new DOMRect(1380, 12, 24, 24));

  await act(async () => plus.click());
  const agentsRow = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    .find(item => item.textContent === 'Agents')!;
  await act(async () => {
    agentsRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  const submenu = document.body.querySelector<HTMLDivElement>('[role="menu"][aria-label="Agents"]')!;
  expect(submenu).not.toBeNull();
  // Even with JSDOM's default zero rowRect, fallback anchors to target (flipped left near right edge), never (2px, 8px).
  expect(submenu.style.left).not.toBe('2px');
  expect(submenu.style.left).toBe('994px');
  expect(submenu.style.top).toBe('40px');

  // Dismiss by clicking outside while submenu is open, then reopen.
  await act(async () => {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  expect(document.body.querySelector('[role="menu"]')).toBeNull();
  await act(async () => plus.click());
  expect(document.body.querySelector('[role="menu"][aria-label="Agents"]')).toBeNull();
});

test('renders the end control after the create button and flags the leading strip', async () => {
  const value = props({ renderEndControl: () => <button type="button" aria-label="End control" /> });
  await act(async () => root.render(<WorkspaceTabStrip {...value} leading />));
  const create = button('New workspace tab');
  const end = button('End control');
  expect(create.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(host.querySelector('.workspace-tab-strip-leading')).not.toBeNull();
  expect(host.querySelector('.top-chrome-leading')).not.toBeNull();
});

test('background presses reach the drag handler but tab buttons stay clickable', async () => {
  const onBackgroundMouseDown = vi.fn();
  await act(async () => root.render(<WorkspaceTabStrip {...props({ onBackgroundMouseDown })} />));
  const frame = host.firstElementChild as HTMLElement;
  await act(async () => { frame.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
  expect(onBackgroundMouseDown).toHaveBeenCalledTimes(1);
  expect(host.querySelector('.workspace-tab-strip-leading')).toBeNull();
});
