import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { ComputerWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { useWorkspaceTabDismissal } from '../useWorkspaceTabDismissal.js';
import { useWorkspaceTabLifecycle } from '../useWorkspaceTabLifecycle.js';

const native = vi.hoisted(() => ({ close: vi.fn(), releaseVoice: vi.fn() }));
vi.mock('../../../../platform/tauri/computer.js', () => ({ computerClose: native.close }));
vi.mock('../../../../platform/tauri/voice.js', () => ({ releaseVoiceInput: native.releaseVoice, unbindVoiceConversation: async () => {} }));

const mirror: ComputerWorkspaceTab = { id: 'computer', kind: 'computer', title: 'Computer', targetApp: 'Notes' };
let root: Root;
let state: WorkspaceTabsState;
let error: string | null;
let close: () => void;
function Probe() {
  const [tabs, setTabs] = useState<WorkspaceTabsState>({ tabs: [mirror], activeId: mirror.id });
  const [failure, setFailure] = useState<string | null>(null);
  const ref = useRef(tabs);
  ref.current = tabs;
  state = tabs;
  error = failure;
  const dismissal = useWorkspaceTabDismissal({ workspaceTabs: tabs });
  const lifecycle = useWorkspaceTabLifecycle({ ...dismissal, documentAgentTabId: null,
    invalidateConversationList: () => {}, setRepositoryFlowError: setFailure,
    setWorkspaceTabs: setTabs, stopDocumentAgent: () => {}, workspaceTabs: tabs, workspaceTabsRef: ref });
  close = () => lifecycle.closeWorkspaceTab(mirror.id);
  return null;
}
beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  native.close.mockReset();
  native.releaseVoice.mockReset().mockResolvedValue(undefined);
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('the computer tab owns recovery until native close acknowledges success', async () => {
  let finish!: () => void;
  native.close.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  await act(async () => close());
  expect(state.tabs).toEqual([mirror]);
  expect(native.releaseVoice).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(state.tabs).toEqual([]);
  expect(native.releaseVoice).toHaveBeenCalledOnce();
});

test('a failed computer close stays retryable with computer-specific copy', async () => {
  native.close.mockRejectedValueOnce(new Error('native failure')).mockResolvedValue(undefined);
  await act(async () => close());
  expect(state.tabs).toEqual([mirror]);
  expect(error).toBe('The computer tab is still open. Try closing it again.');
  expect(native.releaseVoice).not.toHaveBeenCalled();
  await act(async () => close());
  expect(native.close).toHaveBeenCalledTimes(2);
  expect(state.tabs).toEqual([]);
});
