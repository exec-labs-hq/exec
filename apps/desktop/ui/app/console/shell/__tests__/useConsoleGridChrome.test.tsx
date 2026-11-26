import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { useConsoleGridChrome } from '../useConsoleGridChrome.js';

type Options = Parameters<typeof useConsoleGridChrome>[0];
const base: Options = {
  activeThreadId: 'thread', leftRailWidth: 260, rightRailWidth: 300,
  rightPanel: true, route: 'live', sidebarOpen: true,
};
let rootEl: HTMLDivElement;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  rootEl = document.createElement('div');
  rootEl.id = 'root';
  document.body.append(rootEl);
});
afterEach(() => rootEl.remove());

async function chromeFor(overrides: Partial<Options>): Promise<DOMStringMap> {
  function Harness(): null { useConsoleGridChrome({ ...base, ...overrides }); return null; }
  const mount = createRoot(document.createElement('div'));
  await act(async () => mount.render(<Harness />));
  await act(async () => mount.unmount());
  return { ...rootEl.dataset };
}

test('tabs on a live thread put the title bar in compact mode, open or collapsed', async () => {
  expect((await chromeFor({})).titlebar).toBe('compact');
  expect((await chromeFor({ sidebarOpen: false })).titlebar).toBe('compact');
});

test('an empty live thread without tabs uses sidebar or full mode instead of stranding a compact 180px box', async () => {
  expect((await chromeFor({ hasTabs: false, sidebarOpen: true })).titlebar).toBe('compact');
  expect((await chromeFor({ hasTabs: false, sidebarOpen: false })).titlebar).toBe('full');
  expect((await chromeFor({ hasTabs: true, sidebarOpen: false })).titlebar).toBe('compact');
});

test('pages without tabs keep the title bar on the open sidebar so they start flush', async () => {
  expect((await chromeFor({ activeThreadId: null })).titlebar).toBe('sidebar');
  expect((await chromeFor({ route: 'settings:usage' })).titlebar).toBe('sidebar');
});

test('a task chat, or a collapsed sidebar without tabs, keeps the full-width strip', async () => {
  expect((await chromeFor({ taskActive: true })).titlebar).toBe('full');
  expect((await chromeFor({ activeThreadId: null, sidebarOpen: false })).titlebar).toBe('full');
});

test('a bot chat whose header carries the toggle uses the sidebar or compact bar instead of the full strip', async () => {
  expect((await chromeFor({ activeThreadId: null, botHeader: true })).titlebar).toBe('sidebar');
  expect((await chromeFor({ activeThreadId: null, botHeader: true, sidebarOpen: false })).titlebar).toBe('compact');
});

test('mirrors fullscreen so the collapsed title bar can drop the traffic lights width', async () => {
  expect((await chromeFor({ fullscreen: true })).fullscreen).toBe('on');
  expect((await chromeFor({})).fullscreen).toBe('off');
});
