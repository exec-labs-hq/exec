import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import type { WorkspaceTab, WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import { useWorkspaceTabDismissal } from '../useWorkspaceTabDismissal.js';

const mocks = vi.hoisted(() => ({ computerClose: vi.fn().mockResolvedValue(undefined) }));

vi.mock('../../../../platform/tauri/computer.js', () => ({ computerClose: mocks.computerClose }));
vi.mock('../../../../platform/tauri/browser.js', () => ({ browserClose: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../../platform/tauri/voice.js', () => ({
  releaseVoiceInput: vi.fn().mockResolvedValue(undefined),
  unbindVoiceConversation: vi.fn().mockResolvedValue(undefined),
}));

const chat = { id: 'chat-1', kind: 'chat', title: 'Chat' } as WorkspaceTab;
const mirror = { id: 'computer-1', kind: 'computer', title: 'Computer Use' } as WorkspaceTab;

async function dismiss(ids: readonly string[]): Promise<void> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const state: WorkspaceTabsState = { tabs: [chat, mirror], activeId: chat.id };
  let run: ((ids: readonly string[]) => boolean) | null = null;
  function Harness(): null {
    run = useWorkspaceTabDismissal({ workspaceTabs: state }).dismissWorkspaceTabs;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
  expect(run!(ids)).toBe(true);
  await act(async () => root.unmount());
}

test('closing the computer use mirror ends the agent session and its display', async () => {
  mocks.computerClose.mockClear();
  await dismiss([mirror.id]);
  expect(mocks.computerClose).toHaveBeenCalledTimes(1);
});

test('closing another tab leaves the computer use session running', async () => {
  mocks.computerClose.mockClear();
  await dismiss([chat.id]);
  expect(mocks.computerClose).not.toHaveBeenCalled();
});
