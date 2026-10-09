import { Token, type TokenColor } from '@astryxdesign/core/Token';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { ConfidenceLevel, MemoryCandidateRecord } from '../model/types.js';

const LEVELS: Readonly<Record<ConfidenceLevel, { label: string; color: TokenColor; reason: string }>> = {
  high: {
    label: 'High',
    color: 'green',
    reason: 'Strong evidence: you corrected the agent, or it needed several tries.',
  },
  medium: {
    label: 'Medium',
    color: 'yellow',
    reason: 'Some evidence: the agent needed a retry.',
  },
  low: {
    label: 'Low',
    color: 'red',
    reason: 'Weak evidence: no correction from you and little trial and error. Keep it if it would help next time.',
  },
};

/**
 * The band a suggestion falls in, with why. A value this screen does not recognise is
 * left out rather than failing the row, so a mismatch with the service never blanks the queue.
 */
export function ConfidenceBadge({ candidate }: { candidate: MemoryCandidateRecord }): React.JSX.Element | null {
  const level = LEVELS[candidate.confidence_level];
  if (!level) return null;
  return (
    <Tooltip content={level.reason} hasHoverIndication={false}>
      <span className="inline-flex shrink-0">
        <Token size="sm" color={level.color} label={level.label} description={level.reason} className="shrink-0" />
      </span>
    </Tooltip>
  );
}
