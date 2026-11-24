import type { PlanBoardItem } from '../model/plan-board.js';
import { planMeta, type PlanTone } from '../model/plan-presentation.js';

const TONE: Record<PlanTone, string> = {
  success: 'bg-success/10 text-success',
  attention: 'bg-warning/10 text-warning',
  danger: 'bg-destructive/10 text-destructive',
  neutral: 'bg-muted text-muted-foreground',
};

/** A plan's id, kind and state: quiet text for the first two, one small tinted label for the state. */
export function PlanDrawerMeta({ item }: { item: PlanBoardItem }): React.JSX.Element {
  const { id, kind, status } = planMeta(item);
  return (
    <div className="flex min-w-0 items-center gap-2 text-[11.5px] leading-4 text-muted-foreground">
      <span data-plan-id className="shrink-0 font-medium tabular-nums text-foreground/70">{id}</span>
      <span data-plan-kind className="shrink-0">{kind}</span>
      <span data-plan-status className={`min-w-0 truncate rounded-sm px-1.5 py-px font-medium ${TONE[status.tone]}`}>{status.label}</span>
    </div>
  );
}
