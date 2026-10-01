import { gateReasonCopy, outcomeLabel, parseTrajectoryJudgement, scoreBand } from '../model/trajectory-judgement.js';
import { normalizeEpochMs } from '../model/time.js';

interface SummaryRow {
  label: string;
  value: string;
}

function judgedDate(value: number | null | undefined): string | null {
  const timestamp = normalizeEpochMs(value);
  return timestamp ? new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null;
}

export function JudgementSummary({
  judgement,
  judgedAt,
}: {
  judgement?: unknown | null;
  judgedAt?: number | null;
}): React.JSX.Element | null {
  const parsed = parseTrajectoryJudgement(judgement);
  if (!parsed) return null;
  const rows: SummaryRow[] = [
    ...(outcomeLabel(parsed.outcome) ? [{ label: 'Outcome', value: outcomeLabel(parsed.outcome)! }] : []),
    ...(scoreBand(parsed.reusable) ? [{ label: 'Reusable', value: scoreBand(parsed.reusable)! }] : []),
    ...(scoreBand(parsed.evidence) ? [{ label: 'Backed by events', value: scoreBand(parsed.evidence)! }] : []),
    ...(gateReasonCopy(parsed.gateReason) ? [{ label: 'Why', value: gateReasonCopy(parsed.gateReason)! }] : []),
  ];
  if (!rows.length) return null;
  const date = judgedDate(judgedAt);

  return (
    <section className="flex flex-col gap-2" aria-label="Session outcome">
      <p className="type-hint normal-case tracking-normal text-muted-foreground">{date ? `Judged ${date}` : 'Judged'}</p>
      <dl className="divide-y divide-border rounded-sm border border-border bg-card/40 shadow-panel">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-4 px-3.5 py-3">
            <dt className="type-caption text-muted-foreground">{row.label}</dt>
            <dd className="type-caption font-medium text-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
