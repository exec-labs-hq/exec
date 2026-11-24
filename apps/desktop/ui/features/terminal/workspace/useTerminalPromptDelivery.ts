import { useCallback } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { confirmTerminalLaunch } from '../runtime/terminalPromptDelivery.js';
import {
  canLaunchTerminalPrompt,
  findTerminalAgentTab,
  isManagedTerminalId,
  TerminalPromptNotSent,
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
  stageFreshTerminalAgentTab?: (
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: TerminalPromptAgent,
    prompt?: string,
    activate?: boolean,
  ) => { threadId: string; slotId: string };
  revealThread?: (threadId: string) => void;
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
  stageFreshTerminalAgentTab,
  revealThread,
  sendTerminalPrompt,
  workspaceTabs,
}: UseTerminalPromptDeliveryOptions): {
  openAgentSettings: () => void;
  submitTerminalAgentPrompt: (agent: TerminalPromptAgent, text: string) => Promise<void>;
  prefillTerminalAgentPrompt: (agent: TerminalPromptAgent, text: string, targetThreadId?: string | null, submit?: boolean, options?: { confirmLaunch?: boolean; background?: boolean }) => Promise<void>;
  submitTerminalTabPrompt: (terminal: TerminalPromptTarget, text: string) => Promise<void>;
} {
  const submitTerminalAgentPrompt = useCallback(async (
    agent: TerminalPromptAgent,
    text: string,
  ): Promise<void> => {
    if (!activeThread) throw new Error('Open a Project before sending this to a terminal.');
    const running = findTerminalAgentTab(workspaceTabs.tabs, activeThread.id, agent.id);
    const managed = isManagedTerminalId(agent.id);
    if (!running && canLaunchTerminalPrompt(agent, text)) {
      const target = openTerminalAgentTab(activeThread, agent, text);
      if (managed) await confirmTerminalLaunch(target.threadId, target.slotId, agent.name);
      return;
    }
    const target = openTerminalAgentTab(activeThread, agent);
    if (managed) throw new TerminalPromptNotSent(agent.name);
    await sendTerminalPrompt(target.threadId, target.slotId, agent.name, text);
  }, [activeThread, openTerminalAgentTab, sendTerminalPrompt, workspaceTabs.tabs]);

  const prefillTerminalAgentPrompt = useCallback(async (
    agent: TerminalPromptAgent,
    text: string,
    targetThreadId?: string | null,
    submit = false,
    options?: { confirmLaunch?: boolean; background?: boolean },
  ): Promise<void> => {
    const thread = (targetThreadId && threads ? threads.find((t) => t.id === targetThreadId) : null)
      ?? (targetThreadId && activeThread?.id === targetThreadId ? activeThread : null)
      ?? (!targetThreadId ? activeThread : null);
    if (!thread || (options?.background && thread.state !== 'active')) throw new Error('Open a Project before sending this to a terminal.');
    const openFresh = options?.background ? stageFreshTerminalAgentTab : openFreshTerminalAgentTab;
    if (!openFresh) throw new Error('This project is no longer open.');
    if (canLaunchTerminalPrompt(agent, text)) {
      const target = openFresh(thread, agent, text);
      if (options?.confirmLaunch) await confirmTerminalLaunch(target.threadId, target.slotId, agent.name);
      return;
    }
    if (isManagedTerminalId(agent.id)) {
      if (options?.background && stageFreshTerminalAgentTab && revealThread) {
        stageFreshTerminalAgentTab(thread, agent, undefined, true);
        revealThread(thread.id);
      } else {
        openFresh(thread, agent);
      }
      throw new TerminalPromptNotSent(agent.name);
    }
    const target = openFresh(thread, agent);
    await sendTerminalPrompt(target.threadId, target.slotId, agent.name, text, submit);
  }, [activeThread, openFreshTerminalAgentTab, stageFreshTerminalAgentTab, revealThread, sendTerminalPrompt, threads]);

  const submitTerminalTabPrompt = useCallback(async (
    terminal: TerminalPromptTarget,
    text: string,
  ): Promise<void> => {
    const tab = workspaceTabs.tabs.find((tab) => tab.kind === 'terminal'
      && tab.threadId === terminal.threadId && tab.slotId === terminal.slotId);
    if (tab?.kind === 'terminal') {
      if (tab.pausedByArchive) throw new Error('Resume this conversation from Agent sessions before sending a message.');
      if (tab.launch.kind === 'agent' && isManagedTerminalId(tab.launch.agentId)) {
        throw new TerminalPromptNotSent(terminal.agentName);
      }
    }
    await sendTerminalPrompt(terminal.threadId, terminal.slotId, terminal.agentName, text);
  }, [sendTerminalPrompt, workspaceTabs.tabs]);

  const openAgentSettings = useCallback((): void => {
    navigate('settings:agents');
  }, [navigate]);

  return { openAgentSettings, submitTerminalAgentPrompt, prefillTerminalAgentPrompt, submitTerminalTabPrompt };
}
