import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { StandaloneCanvasApp } from '../components/StandaloneCanvasApp.js';
import './support/warm-session-replica.js';

const m = vi.hoisted(() => ({
  closeTab: vi.fn(), ret: vi.fn(), report: vi.fn(), handlers: new Map<string, () => void>(),
}));
vi.mock('../../../platform/tauri/studio/popout.js', () => ({
  studioPopoutReturn: m.ret, studioPopoutReportTabChange: m.report,
}));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: () => void) => { m.handlers.set(name, handler); return () => {}; }),
}));
vi.mock('../../../platform/tauri/window.js', () => ({
  isWindowFullscreen: async () => false, onWindowResized: async () => () => {},
  startWindowDragging: vi.fn(), toggleWindowMaximize: vi.fn(),
}));
vi.mock('../runtime/workspace-context.js', () => ({ useStudioWorkspace: () => ({ closeTab: m.closeTab }) }));
vi.mock('../components/StudioWorkspaceProvider.js', () => ({
  StudioWorkspaceProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('../components/CanvasView.js', () => ({
  CanvasView: ({ tab }: { tab: { title: string } }) => <section aria-label={tab.title} />,
}));

const tab = newCanvasTab({ projectId: 'cp_1', slug: 'hero', threadId: 'thread', title: 'Hero' });
let host: HTMLDivElement;
let root: Root;
const back = () => host.querySelector<HTMLButtonElement>('button[aria-label="Return to workspace"]')!;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  m.handlers.clear();
  m.closeTab.mockResolvedValue(true);
  m.ret.mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<StandaloneCanvasApp payload={{ tab, accountKey: 'user_1' }} />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('shows the canvas under the shared window frame', () => {
  expect(host.querySelector('header')?.textContent).toContain('Hero');
  expect(host.querySelector('section[aria-label="Hero"]')).not.toBeNull();
});

test('returning closes the canvas session here before handing the tab back', async () => {
  await act(async () => back().click());
  expect(m.closeTab).toHaveBeenCalledWith(tab.id);
  expect(m.ret).toHaveBeenCalledTimes(1);
  expect(m.closeTab.mock.invocationCallOrder[0]).toBeLessThan(m.ret.mock.invocationCallOrder[0]!);
});

test('a canvas that will not close stays in its window', async () => {
  m.closeTab.mockResolvedValue(false);
  await act(async () => back().click());
  expect(m.ret).not.toHaveBeenCalled();
});

test('the shell asking the window to close returns the canvas, and an account change hands back directly', async () => {
  await act(async () => m.handlers.get('studio://popout-close-requested')!());
  expect(m.closeTab).toHaveBeenCalledTimes(1);
  expect(m.ret).toHaveBeenCalledTimes(1);
  await act(async () => m.handlers.get('studio://retired')!());
  expect(m.closeTab).toHaveBeenCalledTimes(1);
  expect(m.ret).toHaveBeenCalledTimes(2);
});

test('surfaces a single toast with retry when returning to workspace fails', async () => {
  m.ret.mockRejectedValueOnce(new Error('window closed'));
  await act(async () => back().click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  const toasts = document.body.querySelectorAll('[data-exec-toast]');
  expect(toasts).toHaveLength(1);
  expect(toasts[0]?.textContent).toContain("Canvas couldn't return to the workspace. Try again.");
  const retry = [...document.body.querySelectorAll<HTMLButtonElement>('[data-exec-toast] button')]
    .find((btn) => btn.textContent === 'Try again')!;
  await act(async () => retry.click());
  expect(m.ret).toHaveBeenCalledTimes(2);
});
