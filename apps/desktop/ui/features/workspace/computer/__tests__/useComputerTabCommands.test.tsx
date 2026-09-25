import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { ComputerOpenPayload } from '../../../../platform/tauri/computer.js';
import { useComputerTabCommands } from '../useComputerTabCommands.js';

const mocks = vi.hoisted(() => ({ open: null as null | ((payload: ComputerOpenPayload) => void) }));

vi.mock('../../../../platform/tauri/computer.js', () => ({
  onComputerOpenRequest: vi.fn((handler: (payload: ComputerOpenPayload) => void) => {
    mocks.open = handler;
    return Promise.resolve(() => {});
  }),
}));

const chat = { id: 'chat-1', kind: 'chat', title: 'Chat' } as WorkspaceTab;
const seen: { tabs: WorkspaceTabsState | null; split: unknown; route: string | null } = {
  tabs: null,
  split: null,
  route: null,
};

function Harness(): null {
  const [tabs, setTabs] = useState<WorkspaceTabsState>({ tabs: [chat], activeId: chat.id });
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  seen.tabs = tabs;
  useComputerTabCommands({
    activeThreadId: null,
    setRouteDirect: (route) => { seen.route = route; },
    setWorkspaceRailVisibility: () => {},
    setWorkspaceSplit: (split) => { seen.split = split; },
    setWorkspaceTabs: setTabs,
    workspaceTabsRef: tabsRef,
  });
  return null;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  root = createRoot(host);
  Object.assign(seen, { tabs: null, split: null, route: null });
  mocks.open = null;
});

afterEach(async () => {
  await act(async () => root.unmount());
});

const computerTabs = () => seen.tabs!.tabs.filter((tab) => tab.kind === 'computer');

test('an agent open request shows the mirror in the right split and keeps the left pane active', async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => mocks.open?.({ targetApp: 'Notes', agentName: 'Codex', streamUrl: 'http://127.0.0.1:1/computer/stream' }));

  const [mirror] = computerTabs();
  expect(mirror).toMatchObject({ targetApp: 'Notes', agentName: 'Codex', streamUrl: 'http://127.0.0.1:1/computer/stream' });
  expect(seen.split).toEqual({ tabId: mirror!.id, side: 'right' });
  expect(seen.tabs!.activeId).toBe(chat.id);
  expect(seen.route).toBe('live');
});

test('a later open request retargets the one mirror instead of stacking tabs', async () => {
  await act(async () => root.render(<Harness />));

  await act(async () => mocks.open?.({ targetApp: 'Notes', agentName: 'Codex', streamUrl: 'http://127.0.0.1:1/computer/stream' }));
  const firstId = computerTabs()[0]!.id;
  await act(async () => mocks.open?.({ targetApp: 'Conductor', agentName: 'Antigravity', streamUrl: 'http://127.0.0.1:1/computer/stream' }));

  expect(computerTabs()).toHaveLength(1);
  expect(computerTabs()[0]).toMatchObject({ id: firstId, targetApp: 'Conductor', agentName: 'Antigravity' });
  expect(seen.split).toEqual({ tabId: firstId, side: 'right' });
});
