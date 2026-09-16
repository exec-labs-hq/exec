import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { AgentSessionReason, AgentSessionSummary } from '../../../entities/agent-session/model/contracts.js';
import { reasonOf } from '../../agent-sessions/public.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { bindHarnessChat, createUntitledChat, nameChatFromFirstMessage } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { nextTerminalAgentTitle, openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import { activateTab, emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { loadStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { agentSessionContinue, agentSessionResume } from '../../../platform/tauri/harness/agent-sessions.js';
import { createHarnessSession, sendHarnessText } from '../../../platform/tauri/harness/sessions.js';

type HarnessSessionReady = Awaited<ReturnType<typeof createHarnessSession>>;

interface UseAgentSessionCommandsOptions {
  activeRepositoryId: string | null;
  activeThread: Thread | null;
  activeThreadIdRef: MutableRefObject<string | null>;
  createTerminalSessionId: () => string;
  harnessReadyByConversation: MutableRefObject<Record<string, HarnessSessionReady>>;
  openTerminalAgentTab: (
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: { id: string; name: string; icon: string },
  ) => { threadId: string; slotId: string };
  openThreadWorkspace: (threadId: string) => void;
  sendTerminalContinuation: (threadId: string, slotId: string, agentName: string, ticketId: string) => Promise<void>;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabs: WorkspaceTabsState;
  workspaceTabsByThreadRef: MutableRefObject<Record<string, WorkspaceTabsState>>;
  workspaceThreads: readonly Thread[];
}

/** Reopens native sessions and continues them into either a terminal or managed chat. */
export function useAgentSessionCommands({
  activeRepositoryId,
  activeThread,
  activeThreadIdRef,
  createTerminalSessionId,
  harnessReadyByConversation,
  openTerminalAgentTab,
  openThreadWorkspace,
  sendTerminalContinuation,
  setRouteDirect,
  setWorkspaceTabs,
  workspaceTabs,
  workspaceTabsByThreadRef,
  workspaceThreads,
}: UseAgentSessionCommandsOptions): {
  continueAgentSession: (
    session: AgentSessionSummary,
    destinationAgentId: string,
    scopeRepositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
  resumeAgentSession: (
    session: AgentSessionSummary,
    scopeRepositoryId?: string | null,
  ) => Promise<AgentSessionReason | null>;
} {
  const resumeAgentSession = useCallback(async (
    session: AgentSessionSummary,
    scopeRepositoryId?: string | null,
  ): Promise<AgentSessionReason | null> => {
    const repositoryId = (scopeRepositoryId && scopeRepositoryId.length > 0)
      ? scopeRepositoryId
      : activeRepositoryId;
    if (!repositoryId) return 'repository_unavailable';
    try {
      const outcome = await agentSessionResume(repositoryId, session.id, activeThreadIdRef.current);
      const thread = workspaceThreads.find((item) => item.id === outcome.threadId)
        ?? (activeThread && activeThread.repositoryId === activeRepositoryId ? activeThread : null);
      if (!thread) return 'working_copy_unavailable';

      if (outcome.threadId === activeThreadIdRef.current) {
        const existing = workspaceTabs.tabs.find(
          (tab) => tab.kind === 'terminal'
            && tab.launch.kind === 'agent-session'
            && tab.launch.ticketId === outcome.ticketId,
        );
        if (existing) {
          setWorkspaceTabs((current) => activateTab(current, existing.id));
          setRouteDirect('live');
          return null;
        }
        setWorkspaceTabs((current) => openTerminalTab(current, {
          slotId: createTerminalSessionId(),
          title: nextTerminalAgentTitle(current, outcome.agentName),
          threadId: outcome.threadId,
          cwd: thread.worktreePath,
          launch: {
            kind: 'agent-session',
            ticketId: outcome.ticketId,
            agentName: outcome.agentName,
            icon: outcome.icon,
          },
        }));
        setRouteDirect('live');
        return null;
      }

      const base = workspaceTabsByThreadRef.current[thread.id]
        ?? loadStoredWorkspaceTabs(thread.id)
        ?? emptyWorkspaceTabs();
      const existing = base.tabs.find(
        (tab) => tab.kind === 'terminal'
          && tab.launch.kind === 'agent-session'
          && tab.launch.ticketId === outcome.ticketId,
      );
      workspaceTabsByThreadRef.current[thread.id] = existing
        ? activateTab(base, existing.id)
        : openTerminalTab(base, {
            slotId: createTerminalSessionId(),
            title: nextTerminalAgentTitle(base, outcome.agentName),
            threadId: thread.id,
            cwd: thread.worktreePath,
            launch: {
              kind: 'agent-session',
              ticketId: outcome.ticketId,
              agentName: outcome.agentName,
              icon: outcome.icon,
            },
          });
      openThreadWorkspace(thread.id);
      setRouteDirect('live');
      return null;
    } catch (error) {
      return reasonOf(error);
    }
  }, [
    activeRepositoryId,
    activeThread,
    activeThreadIdRef,
    createTerminalSessionId,
    openThreadWorkspace,
    setRouteDirect,
    setWorkspaceTabs,
    workspaceTabs.tabs,
    workspaceTabsByThreadRef,
    workspaceThreads,
  ]);

  const continueAgentSession = useCallback(async (
    session: AgentSessionSummary,
    destinationAgentId: string,
    scopeRepositoryId?: string | null,
  ): Promise<AgentSessionReason | null> => {
    const repositoryId = (scopeRepositoryId && scopeRepositoryId.length > 0)
      ? scopeRepositoryId
      : activeRepositoryId;
    const thread = activeThread;
    if (!repositoryId || !thread) return 'repository_unavailable';
    try {
      const outcome = await agentSessionContinue(repositoryId, session.id, destinationAgentId, thread.id);
      if (outcome.kind === 'terminal') {
        const target = openTerminalAgentTab(thread, {
          id: outcome.agentId,
          name: outcome.agentName,
          icon: outcome.icon,
        });
        await sendTerminalContinuation(target.threadId, target.slotId, outcome.agentName, outcome.ticketId);
        return null;
      }

      const chat = createUntitledChat(thread.id);
      const ready = await createHarnessSession(thread.id, outcome.harnessId, null);
      harnessReadyByConversation.current[ready.binding.sessionId] = ready;
      setWorkspaceTabs((current) => bindHarnessChat(
        { tabs: [...current.tabs, chat], activeId: chat.id },
        chat.id,
        {
          id: ready.binding.sessionId,
          harnessId: ready.binding.harnessId,
          modelId: ready.binding.modelId,
        },
      ));
      setRouteDirect('live');
      await sendHarnessText(ready.binding.sessionId, '', [], outcome.displayText, outcome.ticketId);
      setWorkspaceTabs((current) => nameChatFromFirstMessage(
        current,
        ready.binding.sessionId,
        outcome.displayText,
      ));
      return null;
    } catch (error) {
      return reasonOf(error);
    }
  }, [
    activeRepositoryId,
    activeThread,
    harnessReadyByConversation,
    openTerminalAgentTab,
    sendTerminalContinuation,
    setRouteDirect,
    setWorkspaceTabs,
  ]);

  return { continueAgentSession, resumeAgentSession };
}
