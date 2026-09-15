import { useEffect, useMemo, useRef } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { useUser } from "@clerk/react";
import type { RemotePlan } from "../../shared/plan-types.js";
import {
  ArchiveGlyph,
  RepoGlyph,
  TaskConversationGlyph,
} from "../../shared/icons.js";
import { HarnessIcon } from "../HarnessIcon.js";
import { useReadyHarnesses } from "../harness-inventory.js";
import { useCadence, type PlanCardDetail } from "./CadenceProvider.js";
import { CadenceEmpty } from "./cadence-ui.js";
import {
  formatHarnessName,
  planProgress,
  planSummaryLine,
  resolvePlanOwner,
} from "./plan-card-data.js";
import { SubPlanProgressRing } from "./plan-glyphs.js";
import { planKeys } from "./plan-identity.js";
import {
  planLaneStatus,
  PlanStatusPill,
  relativeAgeIso,
  type PlanDisplayStatus,
} from "./plan-ui.js";
import { LoadingIndicator } from "../../shared/LoadingIndicator.js";
import { errorMessage } from "../../shared/operations.js";
import { PlanListSkeleton } from "../../shared/skeletons/index.js";
import { PriorityPicker } from "./PlanBoardBody.js";

// Within a repository, plans read in lifecycle order so active work sits above
// finished work. The Board owns lifecycle as the *primary* grouping; the List
// owns repository. If both grouped the same way they would be one view.
//
// Draft leads because an unconfirmed plan is the earliest stage there is, and
// because it is the one bucket still waiting on the person reading the list.
const STATUS_ORDER: Record<PlanDisplayStatus, number> = {
  draft: 0,
  in_progress: 1,
  review: 2,
  blocked: 3,
  done: 4,
};

function PlanListRow({
  plan,
  planKey,
  unavailable,
  onOpen,
}: {
  plan: RemotePlan;
  planKey: string;
  unavailable: boolean;
  onOpen: () => void;
}): React.JSX.Element {
  const { planCardDetail, requestPlanCardDetail, membersByUserId } = useCadence();
  const { user } = useUser();
  const readyHarnesses = useReadyHarnesses();
  const detail: PlanCardDetail | null = planCardDetail(plan);
  const node = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const element = node.current;
    if (!element) return;
    if (typeof IntersectionObserver !== "function") {
      requestPlanCardDetail(plan);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) requestPlanCardDetail(plan);
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [plan, requestPlanCardDetail]);

  const summary = planSummaryLine(detail?.body);
  const progress = detail ? planProgress(detail.subPlans) : null;
  const relativeAge = relativeAgeIso(plan.updatedAt);

  const defaultHarnessId = readyHarnesses.items[0]?.harnessId || "codex";
  const defaultHarness = {
    id: defaultHarnessId,
    name: formatHarnessName(defaultHarnessId),
  };
  const resolvedHarness = detail?.harness
    ? { id: detail.harness.id, name: formatHarnessName(detail.harness.name || detail.harness.id) }
    : defaultHarness;

  const owner = resolvePlanOwner({
    ownerUserId: plan.ownerUserId,
    harness: resolvedHarness,
    member: membersByUserId[plan.ownerUserId] ?? null,
    currentUser: user
      ? {
          userId: user.id,
          displayName: user.fullName?.trim() || user.username?.trim() || "",
          avatarUrl: user.imageUrl ?? "",
        }
      : null,
  });

  const commentsCount = detail?.commentsCount ?? 0;

  const ariaLabel = [
    `Open ${unavailable ? "archived " : ""}plan ${plan.title}`,
    planKey,
    progress?.label,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div
      ref={node}
      role="group"
      aria-label={ariaLabel}
      className={`group relative flex min-h-11 items-center gap-3 border-b border-border px-2 text-left text-[12px] transition-colors duration-(--duration-fast) hover:bg-muted/50 focus-within:bg-muted/30 ${
        unavailable ? "bg-muted/20 hover:bg-muted/30" : ""
      }`}
    >
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={onOpen}
        className="absolute inset-0 z-0 cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 active:bg-accent/40"
      />

      {/* Left side: priority, key, harness icon, title, branch/file, summary */}
      <div className="relative z-10 flex min-w-0 flex-1 items-center gap-2.5 pointer-events-none">
        <div className="pointer-events-auto shrink-0">
          <PriorityPicker plan={plan} readOnly={unavailable} />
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
          <HarnessIcon
            harnessId={owner.harnessId ?? defaultHarness.id}
            label={owner.name || defaultHarness.name}
            size="md"
          />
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

      {/* Right side: comments, progress, status pill, relative age */}
      <div className="relative z-10 flex shrink-0 items-center gap-3.5 pointer-events-none">
        {commentsCount > 0 && (
          <span
            className="inline-flex shrink-0 items-center gap-1 tabular-nums text-[11.5px] text-muted-foreground"
            aria-label={`${commentsCount} ${commentsCount === 1 ? "comment" : "comments"}`}
            title={`${commentsCount} ${commentsCount === 1 ? "comment" : "comments"}`}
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
            <PlanStatusPill plan={plan} />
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

/**
 * The List body of the Plans home: every plan in the organization, grouped by
 * repository, newest first within a lifecycle bucket.
 *
 * It is populated entirely from the cloud plan index (content truth stays on
 * disk), so a member sees every confirmed plan without a local clone. It owns no
 * page header: `PlansPage` owns the one header both views share, which is what
 * keeps a view switch from reflowing the page.
 */
export function PlanListBody({
  query,
  unavailablePlanIds,
  onOpenPlan,
}: {
  query: string;
  unavailablePlanIds: ReadonlySet<string>;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const { plans, plansStatus, plansError, refreshPlans } = useCadence();

  // Keys are derived across the whole index, not the filtered view, so filtering
  // can never renumber a card.
  const keys = useMemo(() => planKeys(plans.map((plan) => plan.id)), [plans]);

  const groups = useMemo(() => {
    const term = query.trim().toLowerCase();
    const matching = term
      ? plans.filter(
          (plan) =>
            plan.title.toLowerCase().includes(term) ||
            plan.repositoryName.toLowerCase().includes(term),
        )
      : plans;
    const byRepository = new Map<string, RemotePlan[]>();
    for (const plan of matching) {
      const key = plan.repositoryName || plan.canonicalRemote || "Repository";
      const bucket = byRepository.get(key) ?? [];
      bucket.push(plan);
      byRepository.set(key, bucket);
    }
    for (const bucket of byRepository.values()) {
      bucket.sort(
        (a, b) =>
          STATUS_ORDER[planLaneStatus(a)] - STATUS_ORDER[planLaneStatus(b)] ||
          Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
      );
    }
    return [...byRepository.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [plans, query]);

  if (plansStatus === "loading" && plans.length === 0) {
    return <PlanListSkeleton />;
  }

  if (plansStatus === "error" && plans.length === 0) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center px-6">
        <Banner
          status="error"
          title={errorMessage(plansError, "Couldn't load plans.")}
          container="card"
          className="w-full max-w-[320px]"
          endContent={
            <Button label="Try again" variant="secondary" size="sm" onClick={() => void refreshPlans()} />
          }
        />
      </div>
    );
  }

  if (plans.length === 0) {
    return <CadenceEmpty title="No plans yet" description="Your plans will appear here." />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* A cached list that failed to refresh keeps its content and says so
          quietly, rather than replacing real plans with an error screen. */}
      {plansStatus === "error" && (
        <Banner
          status="error"
          title="Couldn't refresh plans."
          description="Showing the last known plans."
          container="section"
          endContent={
            <Button label="Try again" variant="secondary" size="sm" onClick={() => void refreshPlans()} />
          }
        />
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-10">
        {groups.map(([repository, rows]) => (
          <section key={repository} className="pt-5">
            <h2 className="sticky top-0 z-10 border-b border-border bg-background/95 pb-2 text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground backdrop-blur-xl">
              {repository}
            </h2>
            <div>
              {rows.map((plan) => (
                <PlanListRow
                  key={plan.id}
                  plan={plan}
                  planKey={keys.get(plan.id) ?? ""}
                  unavailable={unavailablePlanIds.has(plan.id)}
                  onOpen={() => onOpenPlan(plan.id)}
                />
              ))}
            </div>
          </section>
        ))}
        {groups.length === 0 && (
          <div className="py-20 text-center text-[12.5px] text-muted-foreground">
            No plans match your search.
          </div>
        )}
      </div>
    </div>
  );
}
