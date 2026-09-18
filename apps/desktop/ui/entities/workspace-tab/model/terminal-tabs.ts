import { createWorkspaceTabId } from './id.js';
import { activateTab } from './state.js';
import type { WorkspaceTabsState } from './state.js';
import type { TerminalLaunch, TerminalWorkspaceTab } from './types.js';

/** Open (or focus) a terminal instance as a center panel. */
export function openTerminalTab(
  state: WorkspaceTabsState,
  input: {
    slotId: string;
    title: string;
    threadId: string;
    cwd: string;
    launch?: TerminalLaunch;
    workerOutcome?: TerminalWorkspaceTab['workerOutcome'];
    delegation?: {
      workerId: string;
      roleName: string;
    };
  },
  options?: {
    activate?: boolean;
    tabId?: string;
  },
): WorkspaceTabsState {
  const existingIndex = state.tabs.findIndex(
    (tab) =>
      tab.kind === 'terminal' &&
      tab.threadId === input.threadId &&
      (tab.slotId === input.slotId || (options?.tabId && tab.id === options.tabId)),
  );
  if (existingIndex >= 0) {
    const existing = state.tabs[existingIndex] as TerminalWorkspaceTab;
    const updated: TerminalWorkspaceTab = {
      ...existing,
      title: input.title,
      slotId: input.slotId,
      launch: input.launch ?? existing.launch,
      workerOutcome: input.workerOutcome ?? existing.workerOutcome,
      delegation: input.delegation ?? existing.delegation,
    };
    const nextTabs = [...state.tabs];
    nextTabs[existingIndex] = updated;
    return options?.activate === false
      ? { ...state, tabs: nextTabs }
      : { tabs: nextTabs, activeId: existing.id };
  }
  const tab: TerminalWorkspaceTab = {
    id: options?.tabId ?? createWorkspaceTabId('terminal'),
    kind: 'terminal',
    title: input.title,
    slotId: input.slotId,
    threadId: input.threadId,
    cwd: input.cwd,
    launch: input.launch ?? { kind: 'shell' },
    workerOutcome: input.workerOutcome,
    delegation: input.delegation,
  };
  return options?.activate === false
    ? { ...state, tabs: [...state.tabs, tab] }
    : { tabs: [...state.tabs, tab], activeId: tab.id };
}

/**
 * A title that tells two tabs of the same agent apart.
 *
 * Three tabs of the same agent are otherwise indistinguishable in the tab strip.
 * Numbering counts what is currently open, so closing the second tab leaves the
 * third numbered 3: renumbering live tabs would rename a terminal
 * somebody is looking at, which is worse than a gap in the sequence.
 */
export function nextTerminalAgentTitle(
  state: WorkspaceTabsState,
  agentName: string,
): string {
  const taken = new Set(
    state.tabs
      .filter((tab): tab is TerminalWorkspaceTab => tab.kind === 'terminal')
      .filter((tab) => tab.launch.kind === 'agent' && tab.launch.agentName === agentName)
      .map((tab) => tab.title),
  );
  if (!taken.has(agentName)) return agentName;
  for (let index = 2; ; index += 1) {
    const candidate = `${agentName} ${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}
