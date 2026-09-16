import type { JSX, ReactNode } from 'react';

import type { AgentSessionSummary } from '../../../entities/agent-session/model/contracts.js';

/** Marks shown beside a closed group before the count speaks for the rest. */
const MAX_GROUP_AGENT_MARKS = 3;

export interface AgentSessionGroupAgentsProps {
  rows: readonly AgentSessionSummary[];
  renderAgentMark: (agentId: string) => ReactNode;
}

/**
 * Summarises the distinct agents in a collapsed group, newest session first.
 *
 * The count remains in the group heading, so capping marks does not hide the
 * amount of history behind a collapsed section.
 */
export function AgentSessionGroupAgents({
  rows,
  renderAgentMark,
}: AgentSessionGroupAgentsProps): JSX.Element {
  const distinct: string[] = [];
  for (const row of rows) {
    if (!distinct.includes(row.agentId)) distinct.push(row.agentId);
    if (distinct.length === MAX_GROUP_AGENT_MARKS) break;
  }
  return (
    // Hidden from assistive technology: the count is the fact, and reading out
    // a list of agent names for a closed group is noise before a decision.
    <span aria-hidden="true" className="flex shrink-0 items-center gap-1 opacity-70">
      {distinct.map((agentId) => renderAgentMark(agentId))}
    </span>
  );
}
