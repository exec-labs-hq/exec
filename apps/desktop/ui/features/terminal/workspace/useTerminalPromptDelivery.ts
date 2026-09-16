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
  navigate: (target: string) => void;
  openTerminalAgentTab: (
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: TerminalPromptAgent,
    prompt?: string,
  ) => { threadId: string; slotId: string };
  sendTerminalPrompt: (threadId: string, slotId: string, agentName: string, text: string) => Promise<void>;
  workspaceTabs: WorkspaceTabsState;
}

/** Delivers terminal prompts by launch only for an eligible new terminal. */
export function useTerminalPromptDelivery({
  activeThread,
  navigate,
  openTerminalAgentTab,
  sendTerminalPrompt,
  workspaceTabs,
}: UseTerminalPromptDeliveryOptions): {
  openAgentSettings: () => void;
  submitTerminalAgentPrompt: (agent: TerminalPromptAgent, text: string) => Promise<void>;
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

  const submitTerminalTabPrompt = useCallback(async (
    terminal: TerminalPromptTarget,
    text: string,
  ): Promise<void> => {
    await sendTerminalPrompt(terminal.threadId, terminal.slotId, terminal.agentName, text);
  }, [sendTerminalPrompt]);

  const openAgentSettings = useCallback((): void => {
    navigate('settings:agents');
  }, [navigate]);

  return { openAgentSettings, submitTerminalAgentPrompt, submitTerminalTabPrompt };
}
