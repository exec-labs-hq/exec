import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import { PlanChecklistSkeleton } from '../../../components/skeletons/index.js';
import type { PlanDetail, RemotePlan } from '../model/contracts.js';
import type { PlanWorkContext } from '../model/projector.js';
import { PlanChecklist } from './PlanChecklist.js';
import { OpenPlanButton } from './OpenPlanButton.js';
import type { HarnessIconRenderer } from './ActivePlanCard.js';

export function PlanInspectorRow({
  plan,
  detail,
  open,
  loading,
  work,
  defaultHarnessId,
  renderHarnessIcon,
  onToggle,
  onOpen,
  onRetry,
}: {
  plan: RemotePlan;
  detail: PlanDetail | null;
  open: boolean;
  loading: boolean;
  work: PlanWorkContext | null;
  defaultHarnessId: string;
  renderHarnessIcon: HarnessIconRenderer;
  onToggle: () => void;
  onOpen: () => void;
  onRetry: () => void;
}): React.JSX.Element {
  const harnessId = detail?.reviewRuns?.find((run) => run.harnessId)?.harnessId
    || detail?.reviewers?.find((reviewer) => reviewer.harnessId)?.harnessId
    || defaultHarnessId;
  return <section className="border-t border-border first:border-t-0"><div className="flex items-center gap-1 px-1 py-1">
    <button type="button" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} checklist for ${plan.title}`} onClick={onToggle}
      className="group/plan flex min-w-0 flex-1 items-center gap-2 rounded-sm px-1.5 py-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70">
      <span aria-hidden="true" className="shrink-0 text-muted-foreground transition-colors duration-(--duration-fast) group-hover/plan:text-foreground"><Icon icon={open ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" /></span>
      <span className="flex size-4 shrink-0 items-center justify-center rounded-sm border border-border/40 bg-muted/60 p-0.5">{renderHarnessIcon({ harnessId, label: '', size: 'sm' })}</span>
      <span className="min-w-0 flex-1 truncate type-caption font-medium text-foreground">{plan.title}</span>
    </button>
    <OpenPlanButton label={plan.title} onOpen={onOpen} />
  </div>{open && <div className="pb-2 pl-3 pr-1.5">{loading ? <PlanChecklistSkeleton /> : detail ? <PlanChecklist subPlans={detail.subPlans} work={work} collapsible={false} /> : <div className="flex items-center gap-2 px-1.5 py-1 type-caption text-muted-foreground"><span className="min-w-0 flex-1">Checklist is unavailable right now.</span><button type="button" onClick={onRetry} className="shrink-0 rounded-compact-control px-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">Try again</button></div>}</div>}
  </section>;
}
