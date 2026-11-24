import { isManagedTerminalId } from '../../../terminal/model/prompt.js';

/** The tab facts the decision reads; the full workspace tab union satisfies it structurally. */
interface DriverTab {
  kind: string;
  threadId?: string | null;
  sessionId?: string | null;
  pausedByArchive?: true;
  launch?: { kind: string; agentId?: string };
}

const isAgentTerminal = (tab: DriverTab): boolean =>
  tab.kind === 'terminal' && !tab.pausedByArchive && tab.launch?.kind !== 'shell'
  && !(tab.launch?.kind === 'agent' && tab.launch.agentId && isManagedTerminalId(tab.launch.agentId));

/**
 * True when a terminal coding agent, not a managed chat, is who the person is working with on this worktree,
 * so the Canvas must not carry the chat dock. A terminal agent reads the Canvas through its own tools and is
 * told what to do in its terminal.
 *
 * The agent pane showing beside the Canvas decides: a person who switches that pane from a chat to a terminal
 * agent has switched who is driving, however long the chat stays open. With no agent pane showing (the Canvas
 * alone), the worktree decides: a live agent terminal and no started chat. An unsent draft chat does not count.
 */
export function isTerminalDriven(
  tabs: readonly DriverTab[],
  threadId: string | null,
  visible: readonly (DriverTab | null | undefined)[],
): boolean {
  if (!threadId) return false;
  const companion = visible.find((tab): tab is DriverTab =>
    !!tab && tab.threadId === threadId && (tab.kind === 'chat' || isAgentTerminal(tab)));
  if (companion) return companion.kind === 'terminal';
  let terminalAgent = false;
  for (const tab of tabs) {
    if (tab.threadId !== threadId) continue;
    if (tab.kind === 'chat' && tab.sessionId) return false;
    if (isAgentTerminal(tab)) terminalAgent = true;
  }
  return terminalAgent;
}
