import { Icon } from '@astryxdesign/core/Icon';
import { RepoGlyph, TaskConversationGlyph } from '../../../components/icons/index.js';
import { PlanChecklistSkeleton } from '../../../components/skeletons/index.js';
import type { PlanDetail, RemotePlan } from '../model/contracts.js';
import type { PlanWorkContext } from '../model/projector.js';
import { formatHarnessName } from '../model/harness-name.js';
import { PlanChecklist } from './PlanChecklist.js';
import { OpenPlanButton } from './OpenPlanButton.js';

export interface HarnessIconRenderer {
  (input: { harnessId: string; label: string; size: 'sm' | 'lg' }): React.ReactNode;
}

export function ActivePlanCard({
  plan,
  detail,
  work,
  defaultHarnessId,
  renderHarnessIcon,
  onOpen,
}: {
  plan: RemotePlan;
  detail: PlanDetail | null;
  work?: PlanWorkContext | null;
  defaultHarnessId: string;
  renderHarnessIcon: HarnessIconRenderer;
  onOpen: (planId: string) => void;
}): React.JSX.Element {
  const harnessId = detail?.reviewRuns?.find((run) => run.harnessId)?.harnessId
    || detail?.reviewers?.find((reviewer) => reviewer.harnessId)?.harnessId
    || defaultHarnessId;
  const agentName = formatHarnessName(harnessId);
  const commentsCount = detail?.comments?.length ?? 0;
  return <article className="rounded-card border border-border bg-card shadow-panel">
    <div className="p-3"><div className="flex items-start gap-2.5">
      {renderHarnessIcon({ harnessId, label: agentName, size: 'lg' })}
      <div className="min-w-0 flex-1"><h3 className="line-clamp-2 text-[12.5px] font-medium leading-[1.35] tracking-[-0.01em] text-foreground" title={plan.title}>{plan.title}</h3>
        {(plan.branch || commentsCount > 0) && <div className="mt-1 flex min-w-0 items-center gap-1.5 type-micro text-muted-foreground">
          {commentsCount > 0 && <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" aria-label={`${commentsCount} ${commentsCount === 1 ? 'comment' : 'comments'}`}><Icon icon={TaskConversationGlyph} size="xsm" color="inherit" /><span aria-hidden="true">{commentsCount}</span></span>}
          {plan.branch && <><Icon icon={RepoGlyph} size="xsm" color="inherit" /><span className="min-w-0 flex-1 truncate font-mono" title={plan.branch}>{plan.branch}</span></>}
        </div>}
      </div>
      <OpenPlanButton label={plan.title} onOpen={() => onOpen(plan.id)} />
    </div></div>
    {detail ? <PlanChecklist className="border-t border-border px-2 py-1.5" subPlans={detail.subPlans} work={work} /> : <div className="border-t border-border"><PlanChecklistSkeleton /></div>}
  </article>;
}
