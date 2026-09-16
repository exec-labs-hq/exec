import { Icon } from '@astryxdesign/core/Icon';
import { useUser } from '@clerk/react';
import type { RemotePlan } from '../model/contracts.js';
import { relativeAgeIso } from '../model/status.js';
import { useCadence } from '../provider/CadenceContext.js';
import {
  ArchiveGlyph,
  RepoGlyph,
  TaskConversationGlyph,
} from '../../../components/icons/index.js';
import {
  formatHarnessName,
  planProgress,
  planSummaryLine,
  resolvePlanOwner,
} from '../board/model/card-data.js';
import { SubPlanProgressRing } from '../board/PlanBoardGlyphs.js';
import { PlanPriorityPicker } from '../board/PlanPriorityPicker.js';
import { usePlanListRowHydration } from './hooks/usePlanListRowHydration.js';
import { PlanListStatus } from './PlanListStatus.js';

export interface PlanListHarnessIconRenderer {
  (input: { harnessId: string; label: string; size: 'md' }): React.ReactNode;
}

export function PlanListRow({
  plan,
  planKey,
  unavailable,
  defaultHarnessId,
  renderHarnessIcon,
  onOpen,
}: {
  plan: RemotePlan;
  planKey: string;
  unavailable: boolean;
  defaultHarnessId: string;
  renderHarnessIcon: PlanListHarnessIconRenderer;
  onOpen: () => void;
}): React.JSX.Element {
  const { planCardDetail, requestPlanCardDetail, membersByUserId } = useCadence();
  const { user } = useUser();
  const detail = planCardDetail(plan);
  const node = usePlanListRowHydration(plan, requestPlanCardDetail);
  const summary = planSummaryLine(detail?.body);
  const progress = detail ? planProgress(detail.subPlans) : null;
  const relativeAge = relativeAgeIso(plan.updatedAt);
  const defaultHarness = {
    id: defaultHarnessId,
    name: formatHarnessName(defaultHarnessId),
  };
  const resolvedHarness = detail?.harness
    ? {
      id: detail.harness.id,
      name: formatHarnessName(detail.harness.name || detail.harness.id),
    }
    : defaultHarness;
  const owner = resolvePlanOwner({
    ownerUserId: plan.ownerUserId,
    harness: resolvedHarness,
    member: membersByUserId[plan.ownerUserId] ?? null,
    currentUser: user
      ? {
        userId: user.id,
        displayName: user.fullName?.trim() || user.username?.trim() || '',
        avatarUrl: user.imageUrl ?? '',
      }
      : null,
  });
  const commentsCount = detail?.commentsCount ?? 0;
  const ariaLabel = [
    `Open ${unavailable ? 'archived ' : ''}plan ${plan.title}`,
    planKey,
    progress?.label,
  ].filter(Boolean).join(', ');

  return (
    <div
      ref={node}
      role="group"
      aria-label={ariaLabel}
      className={`group relative flex min-h-11 items-center gap-3 border-b border-border px-2 text-left text-[12px] transition-colors duration-(--duration-fast) hover:bg-muted/50 focus-within:bg-muted/30 ${
        unavailable ? 'bg-muted/20 hover:bg-muted/30' : ''
      }`}
    >
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={onOpen}
        className="absolute inset-0 z-0 cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 active:bg-accent/40"
      />

      <div className="pointer-events-none relative z-10 flex min-w-0 flex-1 items-center gap-2.5">
        <div className="pointer-events-auto shrink-0">
          <PlanPriorityPicker plan={plan} readOnly={unavailable} />
        </div>
        {planKey && (
          <span className="shrink-0 font-mono text-[11px] text-kanban-micro-foreground">
            {planKey}
          </span>
        )}
        <div
          className="shrink-0 flex items-center"
          title={owner.name || defaultHarness.name}
        >
          {renderHarnessIcon({
            harnessId: owner.harnessId ?? defaultHarness.id,
            label: owner.name || defaultHarness.name,
            size: 'md',
          })}
        </div>
        <span className="truncate font-medium text-foreground text-[12.5px]">
          {plan.title}
        </span>
        {plan.branch ? (
          <span
            className="hidden sm:inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground max-w-[150px] truncate"
            title={plan.branch}
          >
            <Icon icon={RepoGlyph} size="xsm" color="inherit" />
            <span className="truncate">{plan.branch}</span>
          </span>
        ) : (
          <span
            className="hidden sm:inline-block shrink-0 font-mono text-[11px] text-muted-foreground/70 max-w-[150px] truncate"
            title={`${plan.slug}/plan.md`}
          >
            {plan.slug}/plan.md
          </span>
        )}
        {summary && (
          <span
            className="hidden xl:inline-block truncate text-[11.5px] text-muted-foreground max-w-[260px]"
            title={summary}
          >
            {summary}
          </span>
        )}
      </div>

      <div className="relative z-10 flex shrink-0 items-center gap-3.5 pointer-events-none">
        {commentsCount > 0 && (
          <span
            className="inline-flex shrink-0 items-center gap-1 tabular-nums text-[11.5px] text-muted-foreground"
            aria-label={`${commentsCount} ${commentsCount === 1 ? 'comment' : 'comments'}`}
            title={`${commentsCount} ${commentsCount === 1 ? 'comment' : 'comments'}`}
          >
            <Icon icon={TaskConversationGlyph} size="xsm" color="inherit" />
            <span aria-hidden="true">{commentsCount}</span>
          </span>
        )}
        {progress && (
          <button
            type="button"
            aria-label={`Open checklist for ${plan.title}: ${progress.label}`}
            title="Open checklist"
            onClick={onOpen}
            className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-sm tabular-nums text-[11.5px] text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <SubPlanProgressRing progress={progress} />
            <span>{progress.done}/{progress.total}</span>
          </button>
        )}
        <div className="w-[100px] shrink-0">
          {unavailable ? (
            <span className="inline-flex w-fit items-center gap-1 rounded-pill bg-muted px-2 py-0.5 type-micro text-muted-foreground">
              <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
              Archived
            </span>
          ) : (
            <PlanListStatus plan={plan} />
          )}
        </div>
        <span
          className="w-10 shrink-0 text-right text-[11.5px] tabular-nums text-muted-foreground"
          title={`Updated ${relativeAge}`}
        >
          <span className="sr-only">Updated </span>
          {relativeAge}
        </span>
      </div>
    </div>
  );
}
