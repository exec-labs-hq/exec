import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { useUser } from "@clerk/react";
import type { PlanPriority, RemotePlan } from "../../shared/plan-types.js";
import {
  ArchiveGlyph,
  CheckGlyph,
  RepoGlyph,
  TaskConversationGlyph,
} from "../../shared/icons.js";
import { HarnessIcon } from "../HarnessIcon.js";
import {
  WorkspacePopoverMenu,
  type WorkspaceMenuPosition,
} from "../WorkspacePopoverMenu.js";
import { useReadyHarnesses } from "../harness-inventory.js";
import { useCadence, type PlanCardDetail } from "./CadenceProvider.js";
import { CadenceEmpty } from "./cadence-ui.js";
import {
  formatHarnessName,
  planProgress,
  PLAN_PRIORITY_ORDER,
  planPriorityLabel,
  planSummaryLine,
  resolvePlanOwner,
} from "./plan-card-data.js";
import { PlanPriorityGlyph, PlanStatusGlyph, SubPlanProgressRing } from "./plan-glyphs.js";
// PlanStatusGlyph is a lane-header mark only: repeating it on every card would
// restate the lane the card is already sitting in.
import { planKeys } from "./plan-identity.js";
import { planLaneStatus, relativeAgeIso, type PlanDisplayStatus } from "./plan-ui.js";
import { LoadingIndicator } from "../../shared/LoadingIndicator.js";

// The board is a read-only lens over the real cloud plan index. Status is earned
// by the plan lifecycle, never by dragging, so there is no move affordance and no
// per-lane create button here - creation lives in the Home composer.
//
// Visually the lanes are not containers: they are uniformly transparent columns
// on the page background, so the cards are the only objects with a surface.
//
// This is the Board *body* of the Plans home. It owns no page header and no
// repository control: `PlansPage` owns the one header both views share, and
// passes the active repository down, so switching views never reflows the page.

interface ColumnMeta {
  id: BoardPlanStatus;
  title: string;
  empty: string;
}

type BoardPlanStatus = PlanDisplayStatus | "draft";

// Triage order, not lifecycle order: Blocked is first so the lane that needs a
// person can never be scrolled off the right edge of the board.
const COLUMNS: ColumnMeta[] = [
  { id: "draft", title: "Draft", empty: "No drafts yet." },
  { id: "blocked", title: "Blocked", empty: "Nothing blocked." },
  { id: "in_progress", title: "In progress", empty: "Nothing in progress." },
  { id: "review", title: "Review", empty: "Nothing in review." },
  { id: "done", title: "Done", empty: "Nothing finished yet." },
];

const COLUMN_WIDTH = 300;

/** Wide enough for "No priority" and nothing wider. */
const PRIORITY_MENU_WIDTH = 176;

/**
 * The plan's priority, as a mark that opens the standard Exec menu.
 *
 * It deliberately uses the same anchored menu as the workspace selectors rather
 * than the Astryx `Popover`: that component forces 12px of padding on all four
 * sides and paints its own popover surface under ours, which is what turned a
 * five-row menu into a large square panel with no radius of its own.
 */
function PriorityPicker({ plan, readOnly = false }: { plan: RemotePlan; readOnly?: boolean }): React.JSX.Element {
  const { setPlanPriority } = useCadence();
  const { user, isLoaded } = useUser();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState<WorkspaceMenuPosition | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  // The migration defaults every stored row to `none`; this fallback also
  // keeps a staged desktop update safe if it briefly reads an older API row.
  const currentPriority: PlanPriority = plan.priority ?? "none";
  const label = planPriorityLabel(currentPriority);
  const canSetPriority = !readOnly && isLoaded && user?.id === plan.ownerUserId;

  const choosePriority = useCallback(async (priority: PlanPriority): Promise<void> => {
    if (priority === currentPriority) {
      setMenu(null);
      return;
    }
    setFailed(false);
    setPending(true);
    try {
      await setPlanPriority(plan.id, priority, plan.version);
      setMenu(null);
    } catch {
      // The provider retains the last confirmed value and refreshes its index.
      // Keep this compact recovery copy local to the control that can retry it.
      setFailed(true);
    } finally {
      setPending(false);
    }
  }, [currentPriority, plan.id, plan.version, setPlanPriority]);

  if (!canSetPriority) {
    return (
      <span aria-label={`Priority: ${label}`} title={label} role="img" className="flex size-5 items-center justify-center">
        <PlanPriorityGlyph priority={currentPriority} size="sm" />
      </span>
    );
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        title={label}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        aria-label={`Priority: ${label}. Change priority`}
        onClick={() => {
          const rect = trigger.current?.getBoundingClientRect();
          if (!rect) return;
          setFailed(false);
          // The menu's own marks land exactly under the mark that opened it:
          // 4px of menu padding plus a row's 8px inset, less the 3px the 14px
          // glyph is inset inside its 20px hit target.
          setMenu((current) => (current ? null : { x: rect.left - 9, y: rect.bottom + 6 }));
        }}
        className="flex size-5 items-center justify-center rounded-sm outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        <PlanPriorityGlyph priority={currentPriority} size="sm" />
      </button>
      <WorkspacePopoverMenu
        target={menu}
        width={PRIORITY_MENU_WIDTH}
        ariaLabel="Set plan priority"
        trigger={() => trigger.current}
        onDismiss={() => setMenu(null)}
      >
        {/* A named level, not a row of bare marks: the icon grid made the
            reader decode five silhouettes to find "High", and gave the chosen
            level nowhere to say its own name. The current level is confirmed by
            a trailing check, so no row has to sit permanently highlighted and
            compete with the hovered one. */}
        {PLAN_PRIORITY_ORDER.map((priority) => {
          const selected = priority === currentPriority;
          return (
            <button
              key={priority}
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              aria-label={`Set priority to ${planPriorityLabel(priority)}`}
              disabled={pending}
              onClick={() => void choosePriority(priority)}
              className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted disabled:cursor-wait disabled:opacity-60"
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                <PlanPriorityGlyph priority={priority} size="sm" />
              </span>
              <span className="min-w-0 flex-1 truncate">{planPriorityLabel(priority)}</span>
              {selected && (
                <span className="text-muted-foreground">
                  <Icon icon={CheckGlyph} size="xsm" color="inherit" />
                </span>
              )}
            </button>
          );
        })}
        {failed && (
          <p role="status" className="px-2 pb-0.5 pt-1 type-hint normal-case tracking-normal text-danger">
            Couldn't update priority. Try again.
          </p>
        )}
      </WorkspacePopoverMenu>
    </>
  );
}

function PlanCard({
  plan,
  planKey,
  laneTitle,
  showRepository,
  unavailable,
  onOpen,
}: {
  plan: RemotePlan;
  planKey: string;
  laneTitle: string;
  showRepository: boolean;
  unavailable: boolean;
  onOpen: () => void;
}): React.JSX.Element {
  const { planCardDetail, requestPlanCardDetail, membersByUserId } = useCadence();
  const { user } = useUser();
  const readyHarnesses = useReadyHarnesses();
  const detail: PlanCardDetail | null = planCardDetail(plan);
  const node = useRef<HTMLDivElement | null>(null);

  // Hydrate only what the user can actually see. An IntersectionObserver keeps a
  // 200-plan board at a handful of requests; without one this becomes N+1 across
  // the whole organization.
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

  // The Kanban board is for agents to track and execute work.
  // Resolve the card to the active coding harness or the workspace's ready agent,
  // falling back to "codex" so an agent, not a human username, owns the card.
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
    currentUser: user ? {
      userId: user.id,
      displayName: user.fullName?.trim() || user.username?.trim() || "",
      avatarUrl: user.imageUrl ?? "",
    } : null,
  });

  const commentsCount = detail?.commentsCount ?? 0;

  const ariaLabel = [
    `Open ${unavailable ? "archived " : ""}plan ${plan.title}`,
    laneTitle,
    progress?.label,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div
      ref={node}
      role="group"
      aria-label={ariaLabel}
      className={`group relative rounded-card border border-border/50 p-4 transition-[border-color,background-color] duration-(--duration-fast) hover:border-border ${unavailable ? "bg-muted/30 hover:bg-muted/45" : "bg-card hover:bg-accent/40"}`}
    >
      {/* A native button owns the whole card action. The checklist shortcut is
          its sibling, so both remain valid controls and the visible count can
          take a person directly to the checklist it describes. */}
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={onOpen}
        className="absolute inset-0 z-0 cursor-pointer rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 active:bg-accent"
      />
      <div className="pointer-events-none relative z-10 flex flex-col gap-2.5">
        {/* The title is the card's subject, so it sits on the identity line
            beside the harness that owns the work. The plan key and its priority
            are metadata and live with the rest of it in the footer. */}
        <div className="flex items-center gap-2.5">
          <div className="shrink-0" title={owner.name || defaultHarness.name}>
            <HarnessIcon
              harnessId={owner.harnessId ?? defaultHarness.id}
              label={owner.name || defaultHarness.name}
              size="lg"
            />
          </div>
          <h3 className="min-w-0 flex-1 text-[13px] font-medium leading-[1.35] tracking-[-0.01em] text-foreground line-clamp-2">
            {plan.title}
          </h3>
        </div>

        {summary && (
          <p className="truncate text-[12.5px] leading-(--type-caption-line-height) text-muted-foreground">
            {summary}
          </p>
        )}

        {(showRepository && plan.repositoryName) || plan.branch ? (
          <div className="flex min-w-0 items-center gap-2 type-micro text-muted-foreground">
            <Icon icon={RepoGlyph} size="xsm" color="inherit" />
            {showRepository && plan.repositoryName && (
              <span className="min-w-0 flex-1 truncate" title={plan.repositoryName}>
                {plan.repositoryName}
              </span>
            )}
            {plan.branch && (
              <span className={`${showRepository && plan.repositoryName ? "max-w-1/2 " : "min-w-0 flex-1 "}truncate font-mono`} title={plan.branch}>
                {plan.branch}
              </span>
            )}
          </div>
        ) : null}

        <div className="flex items-center gap-2 border-t border-border/50 pt-2 type-micro text-muted-foreground">
          {/* The 14px mark sits in a 20px hit target, so the negative inset is
              what puts its left edge on the same line as the rows above it. */}
          <div className="-my-0.5 -ml-[3px] flex shrink-0 items-center gap-1.5">
            <div className="pointer-events-auto">
              <PriorityPicker plan={plan} readOnly={unavailable} />
            </div>
            <span className="font-mono text-kanban-micro-foreground">{planKey}</span>
          </div>
          {unavailable && (
            <span className="inline-flex shrink-0 items-center gap-1" title="Archived plan">
              <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
              <span>Archived</span>
            </span>
          )}
          <div className="flex min-w-0 items-center gap-2">
            {commentsCount > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" aria-label={`${commentsCount} ${commentsCount === 1 ? "comment" : "comments"}`}>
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
                className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-sm tabular-nums transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <SubPlanProgressRing progress={progress} />
                <span>{progress.done}/{progress.total}</span>
              </button>
            )}
          </div>
          <span title={`Updated ${relativeAge}`} className="ml-auto shrink-0 tabular-nums">
            <span className="sr-only">Updated </span>
            {relativeAge}
          </span>
        </div>
      </div>
    </div>
  );
}

function Lane({
  meta,
  plans,
  keys,
  showRepository,
  unavailablePlanIds,
  onOpen,
}: {
  meta: ColumnMeta;
  plans: RemotePlan[];
  keys: Map<string, string>;
  showRepository: boolean;
  unavailablePlanIds: ReadonlySet<string>;
  onOpen: (planId: string) => void;
}): React.JSX.Element {
  return (
    <section
      role="group"
      aria-label={`${meta.title}, ${plans.length} ${plans.length === 1 ? "plan" : "plans"}`}
      className="flex h-full shrink-0 flex-col rounded-t-card"
      style={{ flexBasis: COLUMN_WIDTH, width: COLUMN_WIDTH }}
    >
      {/* Header, card edge, and empty line all sit on the same 8px lane inset,
          so a lane has exactly one left edge at every state. */}
      <header className="flex h-9 shrink-0 items-center gap-1.5 px-2">
        <PlanStatusGlyph status={meta.id} />
        <h2 className="text-[12.5px] font-medium tracking-[-0.01em] text-foreground">
          {meta.title}
        </h2>
        <span className="text-[11.5px] tabular-nums text-muted-foreground">
          {plans.length}
        </span>
      </header>

      <div className="kanban-scroller min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {plans.length === 0 ? (
          <p className="pt-1 text-[11.5px] leading-(--type-hint-line-height) text-muted-foreground">
            {meta.empty}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {plans.map((plan) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                planKey={keys.get(plan.id) ?? ""}
                laneTitle={meta.title}
                showRepository={showRepository}
                unavailable={unavailablePlanIds.has(plan.id)}
                onOpen={() => onOpen(plan.id)}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function PlanBoardBody({
  repositoryId,
  unavailablePlanIds,
  onOpenPlan,
}: {
  repositoryId: string;
  unavailablePlanIds: ReadonlySet<string>;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const { plans, plansStatus, refreshPlans } = useCadence();
  const boardRef = useRef<HTMLDivElement | null>(null);

  const onBoardKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const board = boardRef.current;
    if (!board) return;
    const step = Math.max(COLUMN_WIDTH, Math.floor(board.clientWidth * 0.8));
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      board.scrollBy({ left: -step });
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      board.scrollBy({ left: step });
    } else if (event.key === "Home") {
      event.preventDefault();
      board.scrollTo({ left: 0 });
    } else if (event.key === "End") {
      event.preventDefault();
      board.scrollTo({ left: board.scrollWidth });
    }
  }, []);

  const visible = useMemo(
    () =>
      repositoryId === "all"
        ? plans
        : plans.filter((plan) => plan.cloudRepositoryId === repositoryId),
    [plans, repositoryId],
  );

  // Keys are derived across the whole index, not the filtered view, so filtering
  // can never renumber a card.
  const keys = useMemo(() => planKeys(plans.map((plan) => plan.id)), [plans]);

  const plansByColumn = useMemo(() => {
    const map = {
      draft: [],
      in_progress: [],
      review: [],
      done: [],
      blocked: [],
    } as Record<BoardPlanStatus, RemotePlan[]>;
    // Guard against an index status the client does not model yet: bucket only
    // known columns so one unexpected value cannot crash the whole board.
    for (const plan of visible) {
      const column = planLaneStatus(plan);
      map[column].push(plan);
    }
    // Freshest first within a lane: the board is a triage surface.
    for (const list of Object.values(map)) {
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return map;
  }, [visible]);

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
          title="Couldn't load plans."
          container="card"
          className="w-full max-w-[320px]"
          endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refreshPlans()} />}
        />
      </div>
    );
  }

  if (plans.length === 0) {
    return (
      <CadenceEmpty
        title="No plans yet"
        description="Plans appear here and move across the board as work moves through its lifecycle."
      />
    );
  }

  return (
    <div className="cadence-kanban flex min-h-0 flex-1 flex-col bg-background">
      {/* A cached board that failed to refresh keeps its content and says so
          quietly, rather than replacing real plans with an error screen. */}
      {plansStatus === "error" && plans.length > 0 && (
        <Banner
          status="error"
          title="Couldn't refresh plans."
          description="Showing the last known plans."
          container="section"
          endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refreshPlans()} />}
        />
      )}

      <div
        ref={boardRef}
        role="region"
        tabIndex={0}
        aria-label="Plan board"
        onKeyDown={onBoardKeyDown}
        className="kanban-scroller flex min-h-0 flex-1 gap-3 overflow-x-auto overflow-y-hidden px-4 pt-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        {COLUMNS.map((meta) => (
          <Lane
            key={meta.id}
            meta={meta}
            plans={plansByColumn[meta.id]}
            keys={keys}
            showRepository={repositoryId === "all"}
            unavailablePlanIds={unavailablePlanIds}
            onOpen={onOpenPlan}
          />
        ))}
      </div>
    </div>
  );
}
