import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { bindHarnessChat, createUntitledChat, UNTITLED_CHAT_TITLE } from '../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { createHarnessSession } from '../../../platform/tauri/harness/sessions.js';
import { resolveSessionTarget, type SessionTargetRequest } from '../model/session-target.js';

type HarnessSessionReady = Awaited<ReturnType<typeof createHarnessSession>>;

interface UseEnsureHarnessSessionOptions {
  activeThread: Thread | null;
  activeThreadIdRef?: MutableRefObject<string | null>;
  accountId?: string | null;
  composerOwnerTab: WorkspaceTab | null;
  harnessReadyByConversation: MutableRefObject<Record<string, HarnessSessionReady>>;
  resumeManagedConversation: (conversationId: string) => Promise<HarnessSessionReady>;
  setRestoredConversationSnapshots: Dispatch<SetStateAction<Record<string, HarnessConversationSnapshot>>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

/** Ensures the visible worktree owns the immutable conversation selected for a send. */
export function useEnsureHarnessSession({
  activeThread,
  activeThreadIdRef,
  accountId,
  composerOwnerTab,
  harnessReadyByConversation,
  resumeManagedConversation,
  setRestoredConversationSnapshots,
  setWorkspaceTabs,
}: UseEnsureHarnessSessionOptions): {
  ensureHarnessSession: (request: SessionTargetRequest) => Promise<HarnessSessionReady>;
  startFreshHarnessSession: (harnessId: string, modelId: string | null) => Promise<HarnessSessionReady>;
  /** A new chat in `threadId` that is added to the tabs without being brought to the front. */
  startBackgroundChat: (threadId: string, harnessId: string, modelId: string | null) => Promise<HarnessSessionReady>;
} {
  const lifetime = useRef({ accountId, active: true });
  if (lifetime.current.accountId !== accountId) lifetime.current = { accountId, active: true };
  useEffect(() => {
    const current = lifetime.current;
    current.active = true;
    return () => { current.active = false; };
  }, [accountId]);
  const capture = useCallback(() => {
    const owner = lifetime.current;
    const check = (): void => {
      if (owner !== lifetime.current || !owner.active || owner.accountId === null) {
        throw Object.assign(new Error('This chat is no longer open.'), { name: 'cancelled' });
      }
    };
    check(); return check;
  }, []);
  const activeOwner = useRef(activeThread?.id ?? null);
  activeOwner.current = activeThread?.id ?? null;
  const visibleThreadId = useCallback(() => activeThreadIdRef ? activeThreadIdRef.current : activeOwner.current, [activeThreadIdRef]);
  const ensureHarnessSession = useCallback(async (request: SessionTargetRequest): Promise<HarnessSessionReady> => {
    const assertAccount = capture();
    if (!activeThread) throw new Error('Choose an active worktree before starting a coding conversation.');
    let chat = composerOwnerTab?.kind === 'chat'
      ? composerOwnerTab
      : createUntitledChat(activeThread.id);
    if (chat.threadId !== activeThread.id) chat = { ...chat, threadId: activeThread.id };

    const target = resolveSessionTarget(request, {
      conversationId: chat.sessionId,
      harnessId: chat.harnessId,
      selectedModelId: chat.selectedModelId,
    });

    if (target.kind === 'resume') {
      if (request.modelId && chat.selectedModelId !== request.modelId) {
        setWorkspaceTabs((current) => ({
          ...current,
          tabs: current.tabs.map((tab) =>
            tab.id === chat.id ? { ...tab, selectedModelId: request.modelId } : tab
          ),
        }));
      }
      const cached = harnessReadyByConversation.current[target.conversationId];
      if (cached) {
        if (request.modelId && cached.binding) {
          cached.binding.modelId = request.modelId;
        }
        return cached;
      }
      const ready = await resumeManagedConversation(target.conversationId);
      assertAccount();
      return ready;
    }

    if (chat.sessionId) chat = createUntitledChat(activeThread.id);

    const ready = await createHarnessSession(activeThread.id, target.harnessId, target.modelId);
    assertAccount();
    harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    const now = Date.now();
    setRestoredConversationSnapshots((current) => ({
      ...current,
      [ready.binding.sessionId]: {
        binding: {
          id: ready.binding.sessionId,
          threadId: activeThread.id,
          title: UNTITLED_CHAT_TITLE,
          harnessId: ready.binding.harnessId,
          nativeSessionId: ready.binding.nativeSessionId,
          selectedModelId: ready.binding.modelId,
          adapterVersion: ready.binding.adapterVersion,
          state: 'idle',
          lastSequence: 0,
          createdAt: now,
          updatedAt: now,
        },
        items: [],
        turns: [],
      },
    }));
    setWorkspaceTabs((current) => {
      if (visibleThreadId() !== activeThread.id) return current;
      const hasChat = current.tabs.some((tab) => tab.id === chat.id);
      const withChat = hasChat
        ? current
        : { tabs: [...current.tabs, chat], activeId: chat.id };
      return bindHarnessChat(withChat, chat.id, {
        id: ready.binding.sessionId,
        harnessId: ready.binding.harnessId,
        modelId: ready.binding.modelId,
      });
    });
    return ready;
  }, [
    activeThread,
    capture,
    visibleThreadId,
    composerOwnerTab,
    harnessReadyByConversation,
    resumeManagedConversation,
    setRestoredConversationSnapshots,
    setWorkspaceTabs,
  ]);

  const startFreshHarnessSession = useCallback(async (
    harnessId: string,
    modelId: string | null,
  ): Promise<HarnessSessionReady> => {
    const assertAccount = capture();
    if (!activeThread) throw new Error('Choose an active worktree before starting a coding conversation.');
    const chat = createUntitledChat(activeThread.id);
    const ready = await createHarnessSession(activeThread.id, harnessId, modelId);
    assertAccount();
    harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    const now = Date.now();
    setRestoredConversationSnapshots((current) => ({
      ...current,
      [ready.binding.sessionId]: {
        binding: {
          id: ready.binding.sessionId,
          threadId: activeThread.id,
          title: UNTITLED_CHAT_TITLE,
          harnessId: ready.binding.harnessId,
          nativeSessionId: ready.binding.nativeSessionId,
          selectedModelId: ready.binding.modelId,
          adapterVersion: ready.binding.adapterVersion,
          state: 'idle',
          lastSequence: 0,
          createdAt: now,
          updatedAt: now,
        },
        items: [],
        turns: [],
      },
    }));
    if (visibleThreadId() === activeThread.id) setWorkspaceTabs((current) => bindHarnessChat(
      { tabs: [...current.tabs, chat], activeId: chat.id },
      chat.id,
      { id: ready.binding.sessionId, harnessId: ready.binding.harnessId, modelId: ready.binding.modelId },
    ));
    return ready;
  }, [
    activeThread,
    capture,
    visibleThreadId,
    harnessReadyByConversation,
    setRestoredConversationSnapshots,
    setWorkspaceTabs,
  ]);

  const startBackgroundChat = useCallback(async (
    threadId: string,
    harnessId: string,
    modelId: string | null,
  ): Promise<HarnessSessionReady> => {
    const assertAccount = capture();
    const chat = createUntitledChat(threadId);
    const ready = await createHarnessSession(threadId, harnessId, modelId);
    assertAccount();
    harnessReadyByConversation.current[ready.binding.sessionId] = ready;
    const now = Date.now();
    setRestoredConversationSnapshots((current) => ({
      ...current,
      [ready.binding.sessionId]: {
        binding: {
          id: ready.binding.sessionId,
          threadId,
          title: UNTITLED_CHAT_TITLE,
          harnessId: ready.binding.harnessId,
          nativeSessionId: ready.binding.nativeSessionId,
          selectedModelId: ready.binding.modelId,
          adapterVersion: ready.binding.adapterVersion,
          state: 'idle',
          lastSequence: 0,
          createdAt: now,
          updatedAt: now,
        },
        items: [],
        turns: [],
      },
    }));
    // Background history is retained above; only the visible owner may receive a tab.
    if (visibleThreadId() === threadId) setWorkspaceTabs((current) => bindHarnessChat(
      { tabs: [...current.tabs, chat], activeId: current.activeId },
      chat.id,
      { id: ready.binding.sessionId, harnessId: ready.binding.harnessId, modelId: ready.binding.modelId },
    ));
    return ready;
  }, [capture, visibleThreadId, harnessReadyByConversation, setRestoredConversationSnapshots, setWorkspaceTabs]);

  return { ensureHarnessSession, startFreshHarnessSession, startBackgroundChat };
}
