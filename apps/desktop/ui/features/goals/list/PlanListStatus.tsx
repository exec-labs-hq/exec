import { StatusDot } from '@astryxdesign/core/StatusDot';
import { planStatusMeta, type PlanLike } from '../model/status.js';

export function PlanListStatus({ plan }: { plan: PlanLike }): React.JSX.Element {
  const meta = planStatusMeta(plan);
  return (
    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
      <StatusDot variant={meta.variant} label={`${meta.label} status`} />
      {meta.label}
    </span>
  );
}
