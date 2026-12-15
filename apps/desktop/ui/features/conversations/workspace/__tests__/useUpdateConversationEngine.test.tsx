import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessConversationBinding, HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';

const mockUpdate = vi.hoisted(() => vi.fn());
vi.mock('../../../../platform/tauri/harness/conversations.js', () => ({
  updateHarnessConversationEngine: mockUpdate,
}));

import { useUpdateConversationEngine } from '../useUpdateConversationEngine.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

test('updates binding, clears ready & pending resume caches, and updates tabs and snapshots', async () => {
  const updatedBinding: HarnessConversationBinding = {
    id: 'conv_1',
    threadId: 'thread_1',
    title: 'Project chat',
    harnessId: 'codex',
    nativeSessionId: null,
    selectedModelId: 'gpt-5',
    adapterVersion: null,
    state: 'idle',
    lastSequence: 4,
    createdAt: 100,
    updatedAt: 200,
  };
  mockUpdate.mockResolvedValueOnce(updatedBinding);

  const harnessReadyByConversation = { current: { conv_1: { binding: { harnessId: 'claude_code' } }, conv_2: { binding: { harnessId: 'pi' } } } };
  const pendingHarnessResumeByConversation = { current: { conv_1: Promise.resolve({}), conv_2: Promise.resolve({}) } as Record<string, Promise<unknown> | undefined> };
  let tabsState: WorkspaceTabsState = {
    activeId: 'tab_1',
    tabs: [
      { id: 'tab_1', kind: 'chat', title: 'Chat', sessionId: 'conv_1', threadId: 'thread_1', harnessId: 'claude_code', selectedModelId: 'claude-sonnet' },
      { id: 'tab_2', kind: 'chat', title: 'Other', sessionId: 'conv_2', threadId: 'thread_1', harnessId: 'pi', selectedModelId: null },
    ],
  };
  let snapshotsState: Record<string, HarnessConversationSnapshot> = {
    conv_1: {
      binding: {
        id: 'conv_1',
        threadId: 'thread_1',
        title: 'Project chat',
        harnessId: 'claude_code',
        nativeSessionId: 'native_old',
        selectedModelId: 'claude-sonnet',
        adapterVersion: '1.0',
        state: 'ready',
        lastSequence: 4,
        createdAt: 100,
        updatedAt: 150,
      },
      items: [],
      turns: [],
    },
  };

  let api!: ReturnType<typeof useUpdateConversationEngine>;
  function Harness() {
    api = useUpdateConversationEngine({
      harnessReadyByConversation,
      pendingHarnessResumeByConversation,
      setWorkspaceTabs: (updater) => {
        tabsState = typeof updater === 'function' ? updater(tabsState) : updater;
      },
      setRestoredConversationSnapshots: (updater) => {
        snapshotsState = typeof updater === 'function' ? updater(snapshotsState) : updater;
      },
    });
    return null;
  }

  await act(async () => root.render(<Harness />));
  await act(async () => api.updateConversationEngine('conv_1', { harnessId: 'codex', modelId: 'gpt-5' }));

  expect(mockUpdate).toHaveBeenCalledWith('conv_1', 'codex', 'gpt-5');
  expect(harnessReadyByConversation.current.conv_1).toBeUndefined();
  expect(harnessReadyByConversation.current.conv_2).toBeDefined();
  expect(pendingHarnessResumeByConversation.current.conv_1).toBeUndefined();
  expect(pendingHarnessResumeByConversation.current.conv_2).toBeDefined();

  const chat1 = tabsState.tabs[0]!;
  expect(chat1.kind === 'chat' && chat1.harnessId).toBe('codex');
  expect(chat1.kind === 'chat' && chat1.selectedModelId).toBe('gpt-5');
  const chat2 = tabsState.tabs[1]!;
  expect(chat2.kind === 'chat' && chat2.harnessId).toBe('pi');

  const binding = snapshotsState.conv_1!.binding;
  expect(binding.harnessId).toBe('codex');
  expect(binding.selectedModelId).toBe('gpt-5');
  expect(binding.nativeSessionId).toBeNull();
  expect(binding.adapterVersion).toBeNull();
  expect(binding.state).toBe('idle');
});

test('rejects concurrent engine update for the same conversation with conversation_busy', async () => {
  let resolveFirst!: (value: HarnessConversationBinding) => void;
  mockUpdate.mockReturnValueOnce(new Promise<HarnessConversationBinding>((resolve) => {
    resolveFirst = resolve;
  }));

  let api!: ReturnType<typeof useUpdateConversationEngine>;
  function Harness() {
    api = useUpdateConversationEngine({
      harnessReadyByConversation: { current: {} },
      setWorkspaceTabs: vi.fn(),
      setRestoredConversationSnapshots: vi.fn(),
    });
    return null;
  }

  await act(async () => root.render(<Harness />));

  const first = api.updateConversationEngine('conv_1', { harnessId: 'codex', modelId: null });
  await expect(
    api.updateConversationEngine('conv_1', { harnessId: 'pi', modelId: null }),
  ).rejects.toMatchObject({ code: 'conversation_busy' });

  resolveFirst({
    id: 'conv_1',
    threadId: 'thread_1',
    title: 'Project chat',
    harnessId: 'codex',
    nativeSessionId: null,
    selectedModelId: null,
    adapterVersion: null,
    state: 'idle',
    lastSequence: 1,
    createdAt: 100,
    updatedAt: 200,
  });
  await first;
});
