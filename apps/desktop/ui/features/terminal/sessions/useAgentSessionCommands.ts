import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import type { AgentSessionReason, AgentSessionSummary } from '../../../entities/agent-session/model/contracts.js';
import { reasonOf } from '../../agent-sessions/public.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { bindHarnessChat, createUntitledChat, nameChatFromFirstMessage } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { nextTerminalAgentTitle, openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import { activateTab, emptyWorkspaceTabs, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { loadStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { agentSessionContinue, agentSessionGetSourcePath, agentSessionResume } from '../../../platform/tauri/harness/agent-sessions.js';
import { createHarnessSession, sendHarnessText } from '../../../platform/tauri/harness/sessions.js';
import type { TerminalAgentCatalogItem } from '../../../platform/tauri/terminal/catalog.js';
import type { TerminalPromptAgent } from '../model/prompt.js';

type HarnessSessionReady = Awaited<ReturnType<typeof createHarnessSession>>;

interface UseAgentSessionCommandsOptions {
  activeRepositoryId: string | null;
  activeThread: Thread | null;
  activeThreadIdRef: MutableRefObject<string | null>;
  createTerminalSessionId: () => string;
  harnessReadyByConversation: MutableRefObject<Record<string, HarnessSessionReady>>;
  terminalAgents: readonly Pick<TerminalAgentCatalogItem, 'id' | 'enabled' | 'readiness' | 'displayName' | 'icon' | 'acceptsLaunchPrompt'>[];
  prefillTerminalAgentPrompt: (agent: TerminalPromptAgent, prompt: string, threadId?: string | null, submit?: boolean) => Promise<void>;
  openThreadWorkspace: (threadId: string) => void;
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
  terminalAgents,
  prefillTerminalAgentPrompt,
  openThreadWorkspace,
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
            && !tab.pausedByArchive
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
          && !tab.pausedByArchive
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
      if (destinationAgentId.startsWith('terminal:')) {
        const agent = terminalAgents.find((item) => item.id === destinationAgentId && item.enabled && item.readiness === 'ready');
        if (!agent) return 'destination_unavailable';
        const source = await agentSessionGetSourcePath(repositoryId, session.id, thread.id);
        if (activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';
        if (!source.continuationPrompt.trim()) return 'source_unavailable';
        await prefillTerminalAgentPrompt({
          id: agent.id, name: agent.displayName, icon: agent.icon, acceptsLaunchPrompt: agent.acceptsLaunchPrompt,
        }, source.continuationPrompt, thread.id, true);
        return null;
      }
      const outcome = await agentSessionContinue(repositoryId, session.id, destinationAgentId, thread.id);
      if (activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';
      if (outcome.kind !== 'managed') return 'destination_unavailable';

      const chat = createUntitledChat(thread.id);
      const ready = await createHarnessSession(thread.id, outcome.harnessId, null);
      if (activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';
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
      if (activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';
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
    terminalAgents,
    prefillTerminalAgentPrompt,
    activeThreadIdRef,
    setRouteDirect,
    setWorkspaceTabs,
  ]);

  return { continueAgentSession, resumeAgentSession };
}
