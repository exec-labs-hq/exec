import { useCallback, useEffect, useRef, useState } from 'react';
import type { Repository } from '../../../entities/workspace/model/workspace.js';
import type { PlanDetail, RemotePlan } from '../model/contracts.js';
import type { PlanWorkContext } from '../model/projector.js';
import {
  groupPlansByLifecycle,
  plansForRepository,
  WORKSPACE_PLAN_GROUPS,
  workspacePlanGroupStatus,
} from '../model/workspace-plan-groups.js';
import { ActivePlanCard, type HarnessIconRenderer } from './ActivePlanCard.js';
import { PlanInspectorRow } from './PlanInspectorRow.js';
import { PlanRailAccordion, PlanRailEmpty, PlanRailGroup } from './PlanRailGroup.js';

const AUTO_REFRESH_MS = 5_000;

export interface PlanInspectorRailProps {
  repository: Repository | null;
  activePlan?: { planId: string; slug: string; worktreePath: string } | null;
  work?: PlanWorkContext | null;
  onOpenPlan: (planId: string) => void;
  organizationId: string | null;
  plans: readonly RemotePlan[];
  getPlanDetail: (planId: string) => Promise<PlanDetail>;
  ingestPlanProgress: (organizationId: string, planId: string, slug: string, worktreePath: string) => Promise<unknown>;
  defaultHarnessId: string;
  renderHarnessIcon: HarnessIconRenderer;
}

/** The repository-scoped lifecycle rail. It does not own the Canvas portal. */
export function PlanInspectorRail({
  repository,
  activePlan,
  work,
  onOpenPlan,
  organizationId,
  plans,
  getPlanDetail,
  ingestPlanProgress,
  defaultHarnessId,
  renderHarnessIcon,
}: PlanInspectorRailProps): React.JSX.Element {
  const [details, setDetails] = useState<Record<string, PlanDetail>>({});
  const [expandedPlanIds, setExpandedPlanIds] = useState<Set<string>>(() => new Set());
  const [loadingPlanIds, setLoadingPlanIds] = useState<Set<string>>(() => new Set());
  const inFlight = useRef(false);
  const detailInFlight = useRef(new Set<string>());
  const planId = activePlan?.planId ?? null;
  const slug = activePlan?.slug ?? null;
  const worktreePath = activePlan?.worktreePath ?? null;
  const sync = useCallback(async (): Promise<void> => {
    if (!organizationId || !planId || !slug || !worktreePath || inFlight.current) return;
    inFlight.current = true;
    try {
      await ingestPlanProgress(organizationId, planId, slug, worktreePath).catch(() => undefined);
      const next = await getPlanDetail(planId);
      setDetails((current) => ({ ...current, [planId]: next }));
    } catch {
      // Leave the last good view in place; the next tick retries.
    } finally { inFlight.current = false; }
  }, [getPlanDetail, ingestPlanProgress, organizationId, planId, slug, worktreePath]);
  useEffect(() => {
    if (!planId) return;
    void sync();
    const timer = window.setInterval(() => void sync(), AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [planId, sync]);
  const loadDetail = useCallback(async (id: string, force = false): Promise<void> => {
    if ((!force && details[id]) || detailInFlight.current.has(id)) return;
    detailInFlight.current.add(id);
    setLoadingPlanIds((current) => new Set(current).add(id));
    try {
      const next = await getPlanDetail(id);
      setDetails((current) => ({ ...current, [id]: next }));
    } catch {
      // The collapsed row remains useful, and expanding it again retries.
    } finally {
      detailInFlight.current.delete(id);
      setLoadingPlanIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }, [details, getPlanDetail]);
  const togglePlan = useCallback((id: string): void => {
    const opening = !expandedPlanIds.has(id);
    setExpandedPlanIds((current) => {
      const next = new Set(current);
      if (opening) next.add(id);
      else next.delete(id);
      return next;
    });
    if (opening) void loadDetail(id);
  }, [expandedPlanIds, loadDetail]);
  const repositoryPlans = plansForRepository(plans, repository);
  const active = planId ? repositoryPlans.find((plan) => plan.id === planId) ?? null : null;
  const workspacePlans = repositoryPlans.filter((plan) => plan.status !== 'done' || plan.id === planId);
  const grouped = groupPlansByLifecycle(workspacePlans);
  const activeGroup = active ? workspacePlanGroupStatus(active) : 'in_progress';
  if (!repository) return <div className="px-3 py-3"><PlanRailEmpty>Plans appear here once a repository is connected.</PlanRailEmpty></div>;
  return <div className="flex min-h-0 flex-1 flex-col overflow-hidden"><PlanRailAccordion
    className="flex min-h-0 flex-1 flex-col" defaultOpenKey={`workspace.${activeGroup}`} keepOneOpen>
    {WORKSPACE_PLAN_GROUPS.map(({ status, title }) => {
      const rows = grouped.get(status) ?? [];
      return <PlanRailGroup key={status} storageKey={`workspace.${status}`} title={title} fillAvailable
        meta={<span className="tabular-nums type-caption text-muted-foreground">{rows.length}</span>}>
        {rows.length === 0 ? <PlanRailEmpty>{emptyCopy(status)}</PlanRailEmpty> : rows.map((plan) => plan.id === planId
          ? <ActivePlanCard key={plan.id} plan={plan} detail={details[plan.id] ?? null} work={work?.planId === plan.id ? work : null}
              defaultHarnessId={defaultHarnessId} renderHarnessIcon={renderHarnessIcon} onOpen={onOpenPlan} />
          : <PlanInspectorRow key={plan.id} plan={plan} detail={details[plan.id] ?? null} open={expandedPlanIds.has(plan.id)}
              loading={loadingPlanIds.has(plan.id)} work={work?.planId === plan.id ? work : null} defaultHarnessId={defaultHarnessId}
              renderHarnessIcon={renderHarnessIcon} onToggle={() => togglePlan(plan.id)} onOpen={() => onOpenPlan(plan.id)} onRetry={() => void loadDetail(plan.id, true)} />)}
      </PlanRailGroup>;
    })}
  </PlanRailAccordion></div>;
}

function emptyCopy(status: 'in_progress' | 'blocked' | 'review'): string {
  if (status === 'blocked') return 'No blocked plans.';
  if (status === 'review') return 'No plans in review.';
  return 'No plans in progress.';
}
