/**
 * The workspace Plan rail groups every live repository plan by lifecycle.
 *
 * Scope is the repository, not the worktree. A plan belongs to a codebase, so a
 * rail scoped to one worktree described this device's history rather than the
 * work, and went blank in every workspace that had not started a plan.
 *
 * The current plan belongs to its lifecycle group instead of floating above the
 * selectors. Its full card and checklist are therefore part of the same visual
 * hierarchy as every other plan in the repository.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  OpenRefGlyph,
  RepoGlyph,
  TaskConversationGlyph,
} from "../../shared/icons.js";
import type {
  PlanDetail,
  PlanWorkContext,
  RemotePlan,
} from "../../shared/plan-types.js";
import type { Repository } from "../workspace-model.js";
import { execIngest } from "../../shared/ipc.js";
import { LoadingIndicator } from "../../shared/LoadingIndicator.js";
import { HarnessIcon } from "../HarnessIcon.js";
import { useReadyHarnesses } from "../harness-inventory.js";
import { useCadence } from "./CadenceProvider.js";
import { PlanRailAccordion, PlanRailEmpty, PlanRailGroup } from "./plan/PlanRailGroup.js";
import { PlanChecklist } from "./plan/PlanChecklist.js";
import { formatHarnessName } from "./plan-card-data.js";
import {
  WORKSPACE_PLAN_GROUPS,
  groupPlansByLifecycle,
  plansForRepository,
  workspacePlanGroupStatus,
} from "./plan-repository-match.js";

const AUTO_REFRESH_MS = 5_000;

/**
 * What an empty lifecycle group says.
 *
 * The active card is now a row inside its matching group, so the empty state
 * names the group's real contents without an exception for a detached card.
 */
function emptyCopy(status: "in_progress" | "blocked" | "review"): string {
  if (status === "blocked") return "No blocked plans.";
  if (status === "review") return "No plans in review.";
  return "No plans in progress.";
}

export function PlanPanel({
  repository,
  activePlan,
  work,
  onOpenPlan,
}: {
  repository: Repository | null;
  /** The plan this worktree is implementing, when there is one. */
  activePlan?: { planId: string; slug: string; worktreePath: string } | null;
  /** Resolved current plan work, when this worktree has any. */
  work?: PlanWorkContext | null;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const { organizationId, plans, getPlanDetail } = useCadence();
  const [details, setDetails] = useState<Record<string, PlanDetail>>({});
  const [expandedPlanIds, setExpandedPlanIds] = useState<Set<string>>(() => new Set());
  const [loadingPlanIds, setLoadingPlanIds] = useState<Set<string>>(() => new Set());
  const inFlight = useRef(false);
  const detailInFlight = useRef(new Set<string>());

  const planId = activePlan?.planId ?? null;
  const slug = activePlan?.slug ?? null;
  const worktreePath = activePlan?.worktreePath ?? null;

  // Only the active plan is ingested, and only because a person opened the one
  // surface that asks to see progress. Reading what an agent is doing must
  // never change what the plan says is done.
  const sync = useCallback(async (): Promise<void> => {
    if (!organizationId || !planId || !slug || !worktreePath || inFlight.current) return;
    inFlight.current = true;
    try {
      await execIngest(organizationId, planId, slug, worktreePath).catch(() => undefined);
      const next = await getPlanDetail(planId);
      setDetails((current) => ({ ...current, [planId]: next }));
    } catch {
      // Leave the last good view in place; the next tick retries.
    } finally {
      inFlight.current = false;
    }
  }, [organizationId, planId, slug, worktreePath, getPlanDetail]);

  useEffect(() => {
    if (!planId) {
      return;
    }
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
  // Completed plans remain outside this live-work rail, except for an already
  // open plan which must remain discoverable until the person closes its tab.
  const workspacePlans = repositoryPlans.filter((plan) => plan.status !== "done" || plan.id === planId);
  const grouped = groupPlansByLifecycle(workspacePlans);
  const activeGroup = active ? workspacePlanGroupStatus(active) : "in_progress";

  if (!repository) {
    return (
      <div className="px-3 py-3">
        <PlanRailEmpty>Plans appear here once a repository is connected.</PlanRailEmpty>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* No section label above these groups. The rail is already inside a
          repository and a `Plan` destination, so naming either again spends a
          row restating the two things the surrounding chrome has said. */}
      <PlanRailAccordion
        className="flex min-h-0 flex-1 flex-col"
        defaultOpenKey={`workspace.${activeGroup}`}
        keepOneOpen
      >
        {WORKSPACE_PLAN_GROUPS.map(({ status, title }) => {
          const rows = grouped.get(status) ?? [];
          return (
            <PlanRailGroup
              key={status}
              storageKey={`workspace.${status}`}
              title={title}
              fillAvailable
              meta={
                <span className="tabular-nums type-caption text-muted-foreground">
                  {rows.length}
                </span>
              }
            >
              {rows.length === 0 ? (
                <PlanRailEmpty>{emptyCopy(status)}</PlanRailEmpty>
              ) : (
                rows.map((plan) => (
                  plan.id === planId ? (
                    <ActivePlanCard
                      key={plan.id}
                      plan={plan}
                      detail={details[plan.id] ?? null}
                      work={work?.planId === plan.id ? work : null}
                      onOpen={() => onOpenPlan(plan.id)}
                    />
                  ) : (
                    <PlanRow
                      key={plan.id}
                      plan={plan}
                      detail={details[plan.id] ?? null}
                      open={expandedPlanIds.has(plan.id)}
                      loading={loadingPlanIds.has(plan.id)}
                      work={work?.planId === plan.id ? work : null}
                      onToggle={() => togglePlan(plan.id)}
                      onOpen={() => onOpenPlan(plan.id)}
                      onRetry={() => void loadDetail(plan.id, true)}
                    />
                  )
                ))
              )}
            </PlanRailGroup>
          );
        })}
      </PlanRailAccordion>
    </div>
  );
}

/**
 * The active plan is the only full card in a lifecycle group.
 *
 * The group header already says its lifecycle, so the card does not repeat a
 * status dot or badge. The shared checklist lives inside the card, where its
 * toggle and count naturally belong to the active plan.
 */
function ActivePlanCard({
  plan,
  detail,
  work,
  onOpen,
}: {
  plan: RemotePlan;
  detail: PlanDetail | null;
  work?: PlanWorkContext | null;
  onOpen: (planId: string) => void;
}): React.JSX.Element {
  const readyHarnesses = useReadyHarnesses();
  const subPlans = detail?.subPlans ?? [];
  const harnessId =
    detail?.reviewRuns?.find((r) => r.harnessId)?.harnessId ||
    detail?.reviewers?.find((r) => r.harnessId)?.harnessId ||
    readyHarnesses.items[0]?.harnessId ||
    "codex";
  const agentName = formatHarnessName(harnessId);
  const commentsCount = detail?.comments?.length ?? 0;

  return (
    <article className="rounded-card border border-border bg-card shadow-panel">
      <div className="p-3">
        <div className="flex items-start gap-2.5">
          <HarnessIcon harnessId={harnessId} label={agentName} size="lg" />
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-2 text-[12.5px] font-medium leading-[1.35] tracking-[-0.01em] text-foreground" title={plan.title}>
              {plan.title}
            </h3>
            {(plan.branch || commentsCount > 0) && (
              <div className="mt-1 flex min-w-0 items-center gap-1.5 type-micro text-muted-foreground">
                {commentsCount > 0 && (
                  <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" aria-label={`${commentsCount} ${commentsCount === 1 ? "comment" : "comments"}`}>
                    <Icon icon={TaskConversationGlyph} size="xsm" color="inherit" />
                    <span aria-hidden="true">{commentsCount}</span>
                  </span>
                )}
                {plan.branch && (
                  <>
                    <Icon icon={RepoGlyph} size="xsm" color="inherit" />
                    <span className="min-w-0 flex-1 truncate font-mono" title={plan.branch}>{plan.branch}</span>
                  </>
                )}
              </div>
            )}
          </div>
          <OpenPlanButton label={plan.title} onOpen={() => onOpen(plan.id)} />
        </div>
      </div>
      {detail ? (
        <PlanChecklist className="border-t border-border px-2 py-1.5" subPlans={subPlans} work={work} />
      ) : (
        <LoadingIndicator label="Loading checklist" className="border-t border-border px-3 py-2 type-caption text-muted-foreground" />
      )}
    </article>
  );
}

/**
 * The open-plan control.
 *
 * A real 24px target aligned to the title's line rather than a glyph floating
 * against the middle of a two-line block. Note the absence of `className` on
 * `Icon`: Astryx spreads caller props after its own style props, so a
 * `className` silently replaces the size class and the glyph falls back to the
 * source library's 24px default. Tone goes on the wrapper.
 */
function OpenPlanButton({
  label,
  onOpen,
}: {
  label: string;
  onOpen: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={`Open ${label}`}
      title="Open plan"
      onClick={onOpen}
      className="-mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
    >
      <Icon icon={OpenRefGlyph} size="xsm" color="inherit" />
    </button>
  );
}

/**
 * One plan inside a lifecycle group.
 *
 * The row itself is a disclosure so every plan can reveal its own checklist.
 * Opening the full plan remains a separate compact action because expanding a
 * workspace summary must not navigate away from the work at hand.
 */
function PlanRow({
  plan,
  detail,
  open,
  loading,
  work,
  onToggle,
  onOpen,
  onRetry,
}: {
  plan: RemotePlan;
  detail: PlanDetail | null;
  open: boolean;
  loading: boolean;
  work: PlanWorkContext | null;
  onToggle: () => void;
  onOpen: () => void;
  onRetry: () => void;
}): React.JSX.Element {
  const readyHarnesses = useReadyHarnesses();
  const harnessId =
    detail?.reviewRuns?.find((r) => r.harnessId)?.harnessId ||
    detail?.reviewers?.find((r) => r.harnessId)?.harnessId ||
    readyHarnesses.items[0]?.harnessId ||
    "codex";

  return (
    <section className="border-t border-border first:border-t-0">
      <div className="flex items-center gap-1 px-1 py-1">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? "Collapse" : "Expand"} checklist for ${plan.title}`}
          onClick={onToggle}
          className="group/plan flex min-w-0 flex-1 items-center gap-2 rounded-sm px-1.5 py-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <span aria-hidden="true" className="shrink-0 text-muted-foreground transition-colors duration-(--duration-fast) group-hover/plan:text-foreground">
            <Icon icon={open ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
          <span className="flex size-4 shrink-0 items-center justify-center rounded-sm border border-border/40 bg-muted/60 p-0.5">
            <HarnessIcon harnessId={harnessId} label="" size="sm" />
          </span>
          <span className="min-w-0 flex-1 truncate type-caption font-medium text-foreground">{plan.title}</span>
        </button>
        <OpenPlanButton label={plan.title} onOpen={onOpen} />
      </div>

      {open && (
        <div className="pb-2 pl-3 pr-1.5">
          {loading ? (
            <LoadingIndicator label="Loading checklist" className="py-1 type-caption text-muted-foreground" />
          ) : detail ? (
            <PlanChecklist subPlans={detail.subPlans} work={work} collapsible={false} />
          ) : (
            <div className="flex items-center gap-2 px-1.5 py-1 type-caption text-muted-foreground">
              <span className="min-w-0 flex-1">Checklist is unavailable right now.</span>
              <button
                type="button"
                onClick={onRetry}
                className="shrink-0 rounded-compact-control px-1.5 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                Try again
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
