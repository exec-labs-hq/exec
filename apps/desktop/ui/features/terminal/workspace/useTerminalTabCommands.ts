import { useCallback, type Dispatch, type SetStateAction } from 'react';

import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { nextTerminalAgentTitle, openTerminalTab } from '../../../entities/workspace-tab/model/terminal-tabs.js';
import { activateTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { createTerminalSessionId } from '../runtime/terminalRuntime.js';
import { findTerminalAgentTab, terminalPromptSlotId } from '../model/prompt.js';

type TerminalAgent = {
  id: string;
  name: string;
  icon: string;
};

interface UseTerminalTabCommandsOptions {
  activeThread: Thread | null;
  setRouteDirect: (route: string) => void;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabs: WorkspaceTabsState;
}

/** Opens shell and agent tabs without duplicating terminal-session ownership. */
export function useTerminalTabCommands({
  activeThread,
  setRouteDirect,
  setWorkspaceTabs,
  workspaceTabs,
}: UseTerminalTabCommandsOptions): {
  createTerminalAgentTab: (agentId: string, agentName: string, icon: string) => void;
  createTerminalTab: () => void;
  openTerminalAgentTab: (
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: TerminalAgent,
    prompt?: string,
  ) => { threadId: string; slotId: string };
  openFreshTerminalAgentTab: (
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: TerminalAgent,
    prompt?: string,
  ) => { threadId: string; slotId: string };
} {
  const createTerminalTab = useCallback((): void => {
    if (!activeThread) return;
    setWorkspaceTabs((current) => openTerminalTab(current, {
      slotId: createTerminalSessionId(),
      title: 'Terminal',
      threadId: activeThread.id,
      cwd: activeThread.worktreePath,
    }));
    setRouteDirect('live');
  }, [activeThread, setRouteDirect, setWorkspaceTabs]);

  const createTerminalAgentTab = useCallback((agentId: string, agentName: string, icon: string): void => {
    if (!activeThread) return;
    setWorkspaceTabs((current) => openTerminalTab(current, {
      slotId: createTerminalSessionId(),
      title: nextTerminalAgentTitle(current, agentName),
      threadId: activeThread.id,
      cwd: activeThread.worktreePath,
      launch: { kind: 'agent', agentId, agentName, icon },
    }));
    setRouteDirect('live');
  }, [activeThread, setRouteDirect, setWorkspaceTabs]);

  const openTerminalAgentTab = useCallback((
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: TerminalAgent,
    prompt?: string,
  ): { threadId: string; slotId: string } => {
    // A tab from another worktree never qualifies as this agent's terminal.
    const existing = findTerminalAgentTab(workspaceTabs.tabs, thread.id, agent.id);
    if (existing?.kind === 'terminal') {
      setWorkspaceTabs((current) => activateTab(current, existing.id));
      setRouteDirect('live');
      return { threadId: thread.id, slotId: existing.slotId };
    }
    const baseSlotId = terminalPromptSlotId(thread.id, agent.id);
    let slotId = baseSlotId;
    let suffix = 1;
    // Keep archived tabs intact. Deterministic selection still deduplicates
    // repeated opens before React applies the first state update.
    while (workspaceTabs.tabs.some((tab) => tab.kind === 'terminal'
      && tab.threadId === thread.id && tab.slotId === slotId)) {
      slotId = `${baseSlotId}:${suffix++}`;
    }
    setWorkspaceTabs((current) => openTerminalTab(current, {
      slotId,
      title: nextTerminalAgentTitle(current, agent.name),
      threadId: thread.id,
      cwd: thread.worktreePath,
      launch: { kind: 'agent', agentId: agent.id, agentName: agent.name, icon: agent.icon, prompt },
    }));
    setRouteDirect('live');
    return { threadId: thread.id, slotId };
  }, [setRouteDirect, setWorkspaceTabs, workspaceTabs.tabs]);

  const openFreshTerminalAgentTab = useCallback((
    thread: Pick<Thread, 'id' | 'worktreePath'>,
    agent: TerminalAgent,
    prompt?: string,
  ): { threadId: string; slotId: string } => {
    const slotId = createTerminalSessionId();
    setWorkspaceTabs((current) => openTerminalTab(current, {
      slotId,
      title: nextTerminalAgentTitle(current, agent.name),
      threadId: thread.id,
      cwd: thread.worktreePath,
      launch: { kind: 'agent', agentId: agent.id, agentName: agent.name, icon: agent.icon, prompt },
    }));
    setRouteDirect('live');
    return { threadId: thread.id, slotId };
  }, [setRouteDirect, setWorkspaceTabs]);

  return { createTerminalAgentTab, createTerminalTab, openFreshTerminalAgentTab, openTerminalAgentTab };
}
