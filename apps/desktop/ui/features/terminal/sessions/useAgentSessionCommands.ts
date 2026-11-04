import { useCallback } from 'react';
import type { AgentSessionReason, AgentSessionSummary } from '../../../entities/agent-session/model/contracts.js';
import { reasonOf } from '../../agent-sessions/public.js';
import { bindHarnessChat, createUntitledChat, nameChatFromFirstMessage } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { agentSessionContinue, agentSessionGetSourcePath } from '../../../platform/tauri/harness/agent-sessions.js';
import { createHarnessSession, sendHarnessText } from '../../../platform/tauri/harness/sessions.js';
import type { AgentSessionCommandPorts } from './agent-session-command-ports.js';
import { useAgentSessionResume } from './useAgentSessionResume.js';

/** Reopens native sessions and continues them into either a terminal or managed chat. */
export function useAgentSessionCommands(options: AgentSessionCommandPorts) {
  const {
    recordThreadUse,
    captureExplicitThreadAction,
    activeRepositoryId,
    activeThread,
    activeThreadIdRef,
    harnessReadyByConversation,
    terminalAgents,
    prefillTerminalAgentPrompt,
    setRouteDirect,
    setWorkspaceTabs,
  } = options;
  const resumeAgentSession = useAgentSessionResume(options);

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
    const intent = captureExplicitThreadAction?.() ?? { current: () => true,
      recordThreadUse: async (threadId: string) => { await recordThreadUse?.(threadId); } };
    try {
      if (destinationAgentId.startsWith('terminal:')) {
        const agent = terminalAgents.find((item) => item.id === destinationAgentId && item.enabled && item.readiness === 'ready');
        if (!agent) return 'destination_unavailable';
        const source = await agentSessionGetSourcePath(repositoryId, session.id, thread.id);
        if (!intent.current() || activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';
        if (!source.continuationPrompt.trim()) return 'source_unavailable';
        await intent.recordThreadUse(thread.id);
        if (!intent.current() || activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';
        await prefillTerminalAgentPrompt({
          id: agent.id, name: agent.displayName, icon: agent.icon, acceptsLaunchPrompt: agent.acceptsLaunchPrompt,
        }, source.continuationPrompt, thread.id, true);
        return null;
      }
      const outcome = await agentSessionContinue(repositoryId, session.id, destinationAgentId, thread.id);
      if (!intent.current() || activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';
      if (outcome.kind !== 'managed') return 'destination_unavailable';
      await intent.recordThreadUse(thread.id);
      if (!intent.current() || activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';

      const chat = createUntitledChat(thread.id);
      const ready = await createHarnessSession(thread.id, outcome.harnessId, null);
      if (!intent.current() || activeThreadIdRef.current !== thread.id) return 'working_copy_unavailable';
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
    recordThreadUse,
    captureExplicitThreadAction,
  ]);

  return { continueAgentSession, resumeAgentSession };
}
