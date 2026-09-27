import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { BrowserWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { useWorkspaceTabDismissal } from '../useWorkspaceTabDismissal.js';
import { useWorkspaceTabLifecycle } from '../useWorkspaceTabLifecycle.js';

const mocks = vi.hoisted(() => ({
  browserClose: vi.fn().mockResolvedValue(undefined),
  computerClose: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../platform/tauri/computer.js', () => ({ computerClose: mocks.computerClose }));
vi.mock('../../../../platform/tauri/browser.js', () => ({ browserClose: mocks.browserClose }));
vi.mock('../../../../platform/tauri/voice.js', () => ({
  releaseVoiceInput: vi.fn().mockResolvedValue(undefined),
  unbindVoiceConversation: vi.fn().mockResolvedValue(undefined),
}));

const chat = { id: 'chat-1', kind: 'chat', title: 'Chat' } as WorkspaceTab;
const browser: BrowserWorkspaceTab = {
  id: 'browser-1',
  kind: 'browser',
  title: 'Browser',
  url: 'https://example.com',
  webviewLabel: 'browser-1',
};
const mirror = { id: 'computer-1', kind: 'computer', title: 'Computer Use' } as WorkspaceTab;

async function dismiss(ids: readonly string[], tabs: WorkspaceTab[] = [chat, mirror]): Promise<boolean> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const state: WorkspaceTabsState = { tabs, activeId: chat.id };
  let run: ((ids: readonly string[]) => boolean | Promise<boolean>) | null = null;
  function Harness(): null {
    run = useWorkspaceTabDismissal({ workspaceTabs: state }).dismissWorkspaceTabs;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
  let dismissed = false;
  await act(async () => { dismissed = await run!(ids); });
  await act(async () => root.unmount());
  return dismissed;
}

test('closing the computer use mirror ends the agent session and its display', async () => {
  mocks.computerClose.mockClear();
  expect(await dismiss([mirror.id])).toBe(true);
  expect(mocks.computerClose).toHaveBeenCalledTimes(1);
});

test('closing another tab leaves the computer use session running', async () => {
  mocks.computerClose.mockClear();
  expect(await dismiss([chat.id])).toBe(true);
  expect(mocks.computerClose).not.toHaveBeenCalled();
});

test('closing a browser tab destroys its native page', async () => {
  mocks.browserClose.mockClear();
  expect(await dismiss([browser.id], [chat, browser])).toBe(true);
  expect(mocks.browserClose).toHaveBeenCalledWith(browser.webviewLabel);
});

test('a failed browser close keeps the workspace tab open for native recovery', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.browserClose.mockRejectedValueOnce(new Error('WebKit close failed'));
  const host = document.createElement('div');
  const root = createRoot(host);
  let observedTabs: WorkspaceTabsState = { tabs: [], activeId: '' };
  let closeBrowser: (() => void) | null = null;

  function Harness(): null {
    const [workspaceTabs, setWorkspaceTabs] = useState<WorkspaceTabsState>({
      tabs: [chat, browser],
      activeId: chat.id,
    });
    const workspaceTabsRef = useRef(workspaceTabs);
    workspaceTabsRef.current = workspaceTabs;
    observedTabs = workspaceTabs;
    const { dismissWorkspaceTabs } = useWorkspaceTabDismissal({ workspaceTabs });
    const { closeWorkspaceTab } = useWorkspaceTabLifecycle({
      confirmLeave: vi.fn().mockResolvedValue(true),
      dismissWorkspaceTabs,
      documentAgentTabId: null,
      invalidateConversationList: vi.fn(),
      setRepositoryFlowError: vi.fn(),
      setWorkspaceTabs,
      stopDocumentAgent: vi.fn(),
      workspaceTabs,
      workspaceTabsRef,
    });
    closeBrowser = () => closeWorkspaceTab(browser.id);
    return null;
  }

  await act(async () => root.render(<Harness />));
  await act(async () => {
    closeBrowser!();
    await Promise.resolve();
  });

  expect(observedTabs.tabs).toEqual([chat, browser]);
  await act(async () => root.unmount());
});
