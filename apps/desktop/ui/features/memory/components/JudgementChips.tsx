import { Token } from '@astryxdesign/core/Token';
import { isWorthReviewing, outcomeLabel, parseTrajectoryJudgement } from '../model/trajectory-judgement.js';

function isUnknownOutcome(outcome: string): boolean {
  return !outcome || outcome === 'unknown' || outcome === 'none';
}

export function JudgementChips({
  judgement,
  recordedOutcome,
}: {
  judgement?: unknown | null;
  recordedOutcome: string;
}): React.JSX.Element | null {
  const parsed = parseTrajectoryJudgement(judgement);
  const judgedOutcome = outcomeLabel(parsed?.outcome);
  const shouldShowOutcome = isUnknownOutcome(recordedOutcome.toLowerCase())
    && Boolean(judgedOutcome && (parsed?.outcomeConfidence ?? 0) >= 0.7);
  if (!isWorthReviewing(parsed) && !shouldShowOutcome) return null;

  return (
    <span className="flex shrink-0 items-center gap-2">
      {shouldShowOutcome ? <Token size="sm" color="green" label={`${judgedOutcome} (judged)`} className="shrink-0" /> : null}
      {isWorthReviewing(parsed) ? <Token size="sm" color="green" label="Worth reviewing" className="shrink-0" /> : null}
    </span>
  );
}
