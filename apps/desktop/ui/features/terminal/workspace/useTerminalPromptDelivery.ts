import { useCallback } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import {
  findTerminalAgentTab,
  launchPromptDeliverable,
  type TerminalPromptAgent,
} from '../model/prompt.js';

type TerminalPromptTarget = {
  threadId: string;
  slotId: string;
  agentName: string;
};

interface UseTerminalPromptDeliveryOptions {
  activeThread: Thread | null;
  threads?: readonly Thread[];
  navigate: (target: string) => void;
  openTerminalAgentTab: (
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: TerminalPromptAgent,
    prompt?: string,
  ) => { threadId: string; slotId: string };
  openFreshTerminalAgentTab: (
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: TerminalPromptAgent,
    prompt?: string,
  ) => { threadId: string; slotId: string };
  sendTerminalPrompt: (
    threadId: string,
    slotId: string,
    agentName: string,
    text: string,
    submit?: boolean,
  ) => Promise<void>;
  workspaceTabs: WorkspaceTabsState;
}

/** Delivers terminal prompts by launch only for an eligible new terminal. */
export function useTerminalPromptDelivery({
  activeThread,
  threads,
  navigate,
  openTerminalAgentTab,
  openFreshTerminalAgentTab,
  sendTerminalPrompt,
  workspaceTabs,
}: UseTerminalPromptDeliveryOptions): {
  openAgentSettings: () => void;
  submitTerminalAgentPrompt: (agent: TerminalPromptAgent, text: string) => Promise<void>;
  prefillTerminalAgentPrompt: (agent: TerminalPromptAgent, text: string, targetThreadId?: string | null, submit?: boolean) => Promise<void>;
  submitTerminalTabPrompt: (terminal: TerminalPromptTarget, text: string) => Promise<void>;
} {
  const submitTerminalAgentPrompt = useCallback(async (
    agent: TerminalPromptAgent,
    text: string,
  ): Promise<void> => {
    if (!activeThread) throw new Error('Open a Project before sending this to a terminal.');
    const running = findTerminalAgentTab(workspaceTabs.tabs, activeThread.id, agent.id);
    if (!running && agent.acceptsLaunchPrompt && launchPromptDeliverable(text)) {
      openTerminalAgentTab(activeThread, agent, text);
      return;
    }
    const target = openTerminalAgentTab(activeThread, agent);
    await sendTerminalPrompt(target.threadId, target.slotId, agent.name, text);
  }, [activeThread, openTerminalAgentTab, sendTerminalPrompt, workspaceTabs.tabs]);

  const prefillTerminalAgentPrompt = useCallback(async (
    agent: TerminalPromptAgent,
    text: string,
    targetThreadId?: string | null,
    submit = false,
  ): Promise<void> => {
    const thread = (targetThreadId && threads ? threads.find((t) => t.id === targetThreadId) : null)
      ?? (targetThreadId && activeThread?.id === targetThreadId ? activeThread : null)
      ?? (!targetThreadId ? activeThread : null);
    if (!thread) throw new Error('Open a Project before sending this to a terminal.');
    if (agent.acceptsLaunchPrompt && launchPromptDeliverable(text)) {
      openFreshTerminalAgentTab(thread, agent, text);
      return;
    }
    const target = openFreshTerminalAgentTab(thread, agent);
    await sendTerminalPrompt(target.threadId, target.slotId, agent.name, text, submit);
  }, [activeThread, openFreshTerminalAgentTab, sendTerminalPrompt, threads]);

  const submitTerminalTabPrompt = useCallback(async (
    terminal: TerminalPromptTarget,
    text: string,
  ): Promise<void> => {
    if (workspaceTabs.tabs.some((tab) => tab.kind === 'terminal' && tab.pausedByArchive
      && tab.threadId === terminal.threadId && tab.slotId === terminal.slotId)) {
      throw new Error('Resume this conversation from Agent sessions before sending a message.');
    }
    await sendTerminalPrompt(terminal.threadId, terminal.slotId, terminal.agentName, text);
  }, [sendTerminalPrompt, workspaceTabs.tabs]);

  const openAgentSettings = useCallback((): void => {
    navigate('settings:agents');
  }, [navigate]);

  return { openAgentSettings, submitTerminalAgentPrompt, prefillTerminalAgentPrompt, submitTerminalTabPrompt };
}
