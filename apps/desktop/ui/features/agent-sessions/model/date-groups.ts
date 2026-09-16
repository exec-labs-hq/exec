import type { AgentSessionSummary } from '../../../entities/agent-session/model/contracts.js';
import { AGENT_SESSIONS_COPY as COPY } from './copy.js';
import { dateGroupLabel } from './dates.js';

export interface AgentSessionDateGroup {
  label: string;
  /** Whether this group opens by default. */
  recent: boolean;
  rows: AgentSessionSummary[];
}

/** Rows arrive newest first, so groups form in order without a second sort. */
export function groupAgentSessionsByDate(
  rows: readonly AgentSessionSummary[],
): AgentSessionDateGroup[] {
  const groups: AgentSessionDateGroup[] = [];
  for (const row of rows) {
    const label = dateGroupLabel(row.updatedAt);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.rows.push(row);
    else groups.push({ label, recent: RECENT_GROUPS.has(label), rows: [row] });
  }
  return groups;
}

/** Only today's group starts open. */
const RECENT_GROUPS: ReadonlySet<string> = new Set([COPY.today]);

/** Whether a group starts collapsed before someone chooses otherwise. */
export function isAgentSessionDateGroupCollapsedByDefault(group: AgentSessionDateGroup): boolean {
  return !group.recent;
}

/** A stable DOM id for a group label. */
export function agentSessionDateGroupId(label: string): string {
  return `agent-sessions-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
}
