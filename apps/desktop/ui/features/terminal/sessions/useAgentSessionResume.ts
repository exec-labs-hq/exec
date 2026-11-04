import { useCallback } from 'react';
import type { AgentSessionReason, AgentSessionSummary } from '../../../entities/agent-session/model/contracts.js';
import { reasonOf } from '../../agent-sessions/public.js';
import { nextTerminalAgentTitle, openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import { activateTab, emptyWorkspaceTabs } from '../../../entities/workspace-tab/model/state.js';
import { loadStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { agentSessionResume } from '../../../platform/tauri/harness/agent-sessions.js';
import type { AgentSessionCommandPorts } from './agent-session-command-ports.js';

/** Resume restores saved tabs only while its original explicit intent is current. */
export function useAgentSessionResume({
  activeRepositoryId,
  activeThread,
  activeThreadIdRef,
  createTerminalSessionId,
  openThreadWorkspace,
  setRouteDirect,
  setWorkspaceTabs,
  workspaceTabs,
  workspaceTabsByThreadRef,
  workspaceThreads,
  recordThreadUse,
  captureExplicitThreadAction,
}: AgentSessionCommandPorts) {
  return useCallback(async (
    session: AgentSessionSummary,
    scopeRepositoryId?: string | null,
  ): Promise<AgentSessionReason | null> => {
    const repositoryId = (scopeRepositoryId && scopeRepositoryId.length > 0)
      ? scopeRepositoryId
      : activeRepositoryId;
    if (!repositoryId) return 'repository_unavailable';
    const intent = captureExplicitThreadAction?.() ?? { current: () => true,
      recordThreadUse: async (threadId: string) => { await recordThreadUse?.(threadId); } };
    try {
      const outcome = await agentSessionResume(repositoryId, session.id, activeThreadIdRef.current);
      if (!intent.current()) return 'working_copy_unavailable';
      const thread = workspaceThreads.find((item) => item.id === outcome.threadId)
        ?? (activeThread && activeThread.repositoryId === activeRepositoryId ? activeThread : null);
      if (!thread) return 'working_copy_unavailable';
      await intent.recordThreadUse(thread.id);
      if (!intent.current()) return 'working_copy_unavailable';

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
      return intent.current() ? reasonOf(error) : 'working_copy_unavailable';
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
    recordThreadUse,
    captureExplicitThreadAction,
  ]);

}
