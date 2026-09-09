import { useEffect, useMemo, useState } from "react";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useCadence } from "./CadenceProvider.js";
import { PageHeader, RepositorySelect } from "./cadence-ui.js";
import { PlanBoardBody } from "./PlanBoardBody.js";
import { PlanListBody } from "./PlanListBody.js";

export type PlansView = "list" | "board";

/**
 * The Plans home: one destination for every plan in the organization.
 *
 * `Kanban` and `Artifacts` were two sidebar entries over the same collection,
 * which forced a person to learn an internal distinction before they could find
 * a plan. This page owns the single header both views share; the bodies own only
 * their content. List is the default because retrieval by name is far more
 * common than lane triage.
 *
 * The two views group differently on purpose: List by repository, Board by
 * lifecycle. If they grouped the same way, they would be one view.
 *
 * The view is local state rather than part of the route, so a shared `plans`
 * link is deterministic for whoever opens it.
 */
export function PlansPage({
  initialView,
  unavailablePlanIds,
  onOpenPlan,
}: {
  initialView: PlansView;
  unavailablePlanIds: ReadonlySet<string>;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const { plans } = useCadence();
  const [view, setView] = useState<PlansView>(initialView);
  const [query, setQuery] = useState("");
  const [repositoryId, setRepositoryId] = useState("all");

  // Navigating to the page again with a different intent (an old `kanban` link,
  // say) should honour that intent rather than silently keeping the last view.
  useEffect(() => setView(initialView), [initialView]);

  // Repository options come from the plans themselves so the filter can never
  // point at a repository with nothing to show.
  const repositoryOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const plan of plans) {
      if (!byId.has(plan.cloudRepositoryId)) {
        byId.set(plan.cloudRepositoryId, plan.repositoryName || "Repository");
      }
    }
    return [...byId.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [plans]);

  // A repository can drop out of the index (all its plans deleted) while it is
  // the active filter; fall back to "all" so the board never shows a stale, empty
  // selection with no way to recover.
  useEffect(() => {
    if (
      repositoryId !== "all" &&
      !repositoryOptions.some((option) => option.id === repositoryId)
    ) {
      setRepositoryId("all");
    }
  }, [repositoryOptions, repositoryId]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <PageHeader title="Plans">
        {/* One control slot. It carries whatever the active view needs, never
            two controls where one of them is inert. */}
        {view === "list" ? (
          <TextInput
            label="Search plans"
            isLabelHidden
            size="sm"
            value={query}
            placeholder="Search plans"
            onChange={setQuery}
            width={180}
          />
        ) : (
          <RepositorySelect
            options={repositoryOptions}
            value={repositoryId}
            onChange={setRepositoryId}
          />
        )}
        <SegmentedControl
          label="Plan view"
          size="sm"
          value={view}
          onChange={(next) => setView(next as PlansView)}
        >
          <SegmentedControlItem value="board" label="Board" />
          <SegmentedControlItem value="list" label="List" />
        </SegmentedControl>
      </PageHeader>

      {/* Only the active body is mounted. Keeping the Board mounted behind a
          hidden view would keep its viewport-driven detail hydration running for
          a surface nobody is looking at. `query` and `repositoryId` live here, so
          a round trip through the other view never loses them. */}
      {view === "list" ? (
        <PlanListBody query={query} unavailablePlanIds={unavailablePlanIds} onOpenPlan={onOpenPlan} />
      ) : (
        <PlanBoardBody repositoryId={repositoryId} unavailablePlanIds={unavailablePlanIds} onOpenPlan={onOpenPlan} />
      )}
    </div>
  );
}
