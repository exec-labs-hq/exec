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
  },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab) => tab.kind === 'terminal' && tab.threadId === input.threadId && tab.slotId === input.slotId,
  );
  if (existing) return activateTab(state, existing.id);
  const tab: TerminalWorkspaceTab = {
    id: createWorkspaceTabId('terminal'),
    kind: 'terminal',
    title: input.title,
    slotId: input.slotId,
    threadId: input.threadId,
    cwd: input.cwd,
    launch: input.launch ?? { kind: 'shell' },
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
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
