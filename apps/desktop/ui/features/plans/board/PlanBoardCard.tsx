import { Icon } from '@astryxdesign/core/Icon';
import { useUser } from '@clerk/react';
import type { RemotePlan } from '../model/contracts.js';
import { relativeAgeIso } from '../model/status.js';
import { useCadence } from '../provider/CadenceContext.js';
import { ArchiveGlyph, RepoGlyph, TaskConversationGlyph } from '../../../components/icons/index.js';
import { formatHarnessName, planProgress, planSummaryLine, resolvePlanOwner } from './model/card-data.js';
import { usePlanBoardCardHydration } from './hooks/usePlanBoardCardHydration.js';
import { PlanPriorityPicker } from './PlanPriorityPicker.js';
import { SubPlanProgressRing } from './PlanBoardGlyphs.js';

export interface PlanBoardHarnessIconRenderer {
  (input: { harnessId: string; label: string; size: 'lg' }): React.ReactNode;
}

export function PlanBoardCard({
  plan,
  planKey,
  laneTitle,
  showRepository,
  unavailable,
  defaultHarnessId,
  renderHarnessIcon,
  onOpen,
}: {
  plan: RemotePlan;
  planKey: string;
  laneTitle: string;
  showRepository: boolean;
  unavailable: boolean;
  defaultHarnessId: string;
  renderHarnessIcon: PlanBoardHarnessIconRenderer;
  onOpen: () => void;
}): React.JSX.Element {
  const { planCardDetail, requestPlanCardDetail, membersByUserId } = useCadence();
  const { user } = useUser();
  const detail = planCardDetail(plan);
  const node = usePlanBoardCardHydration(plan, requestPlanCardDetail);
  const summary = planSummaryLine(detail?.body);
  const progress = detail ? planProgress(detail.subPlans) : null;
  const relativeAge = relativeAgeIso(plan.updatedAt);
  const defaultHarness = { id: defaultHarnessId, name: formatHarnessName(defaultHarnessId) };
  const resolvedHarness = detail?.harness
    ? { id: detail.harness.id, name: formatHarnessName(detail.harness.name || detail.harness.id) }
    : defaultHarness;
  const owner = resolvePlanOwner({
    ownerUserId: plan.ownerUserId,
    harness: resolvedHarness,
    member: membersByUserId[plan.ownerUserId] ?? null,
    currentUser: user ? {
      userId: user.id,
      displayName: user.fullName?.trim() || user.username?.trim() || '',
      avatarUrl: user.imageUrl ?? '',
    } : null,
  });
  const commentsCount = detail?.commentsCount ?? 0;
  const ariaLabel = [`Open ${unavailable ? 'archived ' : ''}plan ${plan.title}`, laneTitle, progress?.label].filter(Boolean).join(', ');
  return <div ref={node} role="group" aria-label={ariaLabel}
    className={`group relative rounded-card border border-border/50 p-4 transition-[border-color,background-color] duration-(--duration-fast) hover:border-border ${unavailable ? 'bg-muted/30 hover:bg-muted/45' : 'bg-card hover:bg-accent/40'}`}>
    <button type="button" aria-label={ariaLabel} onClick={onOpen}
      className="absolute inset-0 z-0 cursor-pointer rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 active:bg-accent" />
    <div className="pointer-events-none relative z-10 flex flex-col gap-2.5">
      <div className="flex items-center gap-2.5">
        <div className="shrink-0" title={owner.name || defaultHarness.name}>{renderHarnessIcon({ harnessId: owner.harnessId ?? defaultHarness.id, label: owner.name || defaultHarness.name, size: 'lg' })}</div>
        <h3 className="min-w-0 flex-1 text-[13px] font-medium leading-[1.35] tracking-[-0.01em] text-foreground line-clamp-2">{plan.title}</h3>
      </div>
      {summary && <p className="truncate text-[12.5px] leading-(--type-caption-line-height) text-muted-foreground">{summary}</p>}
      {(showRepository && plan.repositoryName) || plan.branch ? <div className="flex min-w-0 items-center gap-2 type-micro text-muted-foreground">
        <Icon icon={RepoGlyph} size="xsm" color="inherit" />
        {showRepository && plan.repositoryName && <span className="min-w-0 flex-1 truncate" title={plan.repositoryName}>{plan.repositoryName}</span>}
        {plan.branch && <span className={`${showRepository && plan.repositoryName ? 'max-w-1/2 ' : 'min-w-0 flex-1 '}truncate font-mono`} title={plan.branch}>{plan.branch}</span>}
      </div> : null}
      <div className="flex items-center gap-2 border-t border-border/50 pt-2 type-micro text-muted-foreground">
        <div className="-my-0.5 -ml-[3px] flex shrink-0 items-center gap-1.5"><div className="pointer-events-auto"><PlanPriorityPicker plan={plan} readOnly={unavailable} /></div><span className="font-mono text-kanban-micro-foreground">{planKey}</span></div>
        {unavailable && <span className="inline-flex shrink-0 items-center gap-1" title="Archived plan"><Icon icon={ArchiveGlyph} size="xsm" color="inherit" /><span>Archived</span></span>}
        <div className="flex min-w-0 items-center gap-2">
          {commentsCount > 0 && <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" aria-label={`${commentsCount} ${commentsCount === 1 ? 'comment' : 'comments'}`}><Icon icon={TaskConversationGlyph} size="xsm" color="inherit" /><span aria-hidden="true">{commentsCount}</span></span>}
          {progress && <button type="button" aria-label={`Open checklist for ${plan.title}: ${progress.label}`} title="Open checklist" onClick={onOpen} className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-sm tabular-nums transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><SubPlanProgressRing progress={progress} /><span>{progress.done}/{progress.total}</span></button>}
        </div>
        <span title={`Updated ${relativeAge}`} className="ml-auto shrink-0 tabular-nums"><span className="sr-only">Updated </span>{relativeAge}</span>
      </div>
    </div>
  </div>;
}
