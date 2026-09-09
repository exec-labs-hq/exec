import { useMemo } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import type { RemotePlan } from "../../shared/plan-types.js";
import { useCadence } from "./CadenceProvider.js";
import { CadenceEmpty } from "./cadence-ui.js";
import {
  planLaneStatus,
  PlanStatusPill,
  relativeAgeIso,
  type PlanDisplayStatus,
} from "./plan-ui.js";
import { LoadingIndicator } from "../../shared/LoadingIndicator.js";
import { Icon } from "@astryxdesign/core/Icon";
import { ArchiveGlyph } from "../../shared/icons.js";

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
    return (
      <div className="grid min-h-0 flex-1 place-items-center">
        <LoadingIndicator label="Loading plans" />
      </div>
    );
  }

  if (plansStatus === "error" && plans.length === 0) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center px-6">
        <Banner
          status="error"
          title={plansError?.message ?? "Couldn't load plans."}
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
                <button
                  key={plan.id}
                  type="button"
                  onClick={() => onOpenPlan(plan.id)}
                  className={`grid min-h-11 w-full grid-cols-[minmax(180px,1.6fr)_minmax(110px,1fr)_120px_54px] items-center gap-3 border-b border-border px-1 text-left text-[12px] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 ${unavailablePlanIds.has(plan.id) ? "bg-muted/25" : ""}`}
                >
                  <span className="truncate font-medium text-foreground">{plan.title}</span>
                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                    {plan.slug}/plan.md
                  </span>
                  {unavailablePlanIds.has(plan.id) ? (
                    <span className="inline-flex w-fit items-center gap-1 rounded-pill bg-muted px-2 py-0.5 type-micro text-muted-foreground">
                      <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
                      Archived
                    </span>
                  ) : <PlanStatusPill plan={plan} />}
                  <span className="text-right text-muted-foreground">
                    {relativeAgeIso(plan.updatedAt)}
                  </span>
                </button>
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
