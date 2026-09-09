import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { Popover } from "@astryxdesign/core/Popover";
import { useUser } from "@clerk/react";
import type { PlanPriority, RemotePlan } from "../../shared/plan-types.js";
import { ArchiveGlyph, CheckGlyph } from "../../shared/icons.js";
import { HarnessIcon } from "../HarnessIcon.js";
import { useCadence, type PlanCardDetail } from "./CadenceProvider.js";
import { CadenceEmpty } from "./cadence-ui.js";
import {
  planProgress,
  PLAN_PRIORITY_ORDER,
  planPriorityLabel,
  planSummaryLine,
  resolvePlanOwner,
  type PlanOwner,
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

const PRIORITY_OPTION_TONE: Record<PlanPriority, string> = {
  none: "bg-muted text-muted-foreground",
  urgent: "bg-danger/10 text-danger",
  high: "bg-act/15 text-act",
  medium: "bg-act/10 text-act",
  low: "bg-agent/10 text-agent",
};

/** A 16px creator marker: harness mark, member avatar, or resilient monogram. */
function OwnerAvatar({ owner }: { owner: PlanOwner }): React.JSX.Element | null {
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);

  if (owner.kind === "harness" && owner.harnessId) {
    return (
      <span className="grid size-4 shrink-0 place-items-center">
        <HarnessIcon harnessId={owner.harnessId} label="" size="md" />
      </span>
    );
  }
  if (owner.avatarUrl && failedAvatarUrl !== owner.avatarUrl) {
    return (
      <img
        src={owner.avatarUrl}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        onError={() => setFailedAvatarUrl(owner.avatarUrl ?? null)}
        className="size-4 shrink-0 rounded-pill border border-border object-cover"
      />
    );
  }
  if (!owner.monogram) return null;
  return (
    <span
      aria-hidden="true"
      className="grid size-4 shrink-0 place-items-center rounded-pill border border-border bg-muted text-[8px] font-medium text-muted-foreground"
    >
      {owner.monogram}
    </span>
  );
}

function PriorityPicker({ plan, readOnly = false }: { plan: RemotePlan; readOnly?: boolean }): React.JSX.Element {
  const { setPlanPriority } = useCadence();
  const { user, isLoaded } = useUser();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  // The migration defaults every stored row to `none`; this fallback also
  // keeps a staged desktop update safe if it briefly reads an older API row.
  const currentPriority: PlanPriority = plan.priority ?? "none";
  const label = planPriorityLabel(currentPriority);
  const canSetPriority = !readOnly && isLoaded && user?.id === plan.ownerUserId;

  const choosePriority = useCallback(async (priority: PlanPriority): Promise<void> => {
    if (priority === currentPriority) {
      setOpen(false);
      return;
    }
    setFailed(false);
    setPending(true);
    try {
      await setPlanPriority(plan.id, priority, plan.version);
      setOpen(false);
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
      <span aria-hidden="true" title={label} className="flex size-5 items-center justify-center">
        <PlanPriorityGlyph priority={currentPriority} size="sm" />
      </span>
    );
  }

  return (
    <Popover
      content={(
        <div className="flex flex-col">
          <div
            role="menu"
            aria-label="Set plan priority"
            className="flex flex-col gap-1 p-1"
            onKeyDown={(event) => {
              const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const delta = event.key === "ArrowDown" ? 1 : -1;
                items[(index + delta + items.length) % items.length]?.focus();
              } else if (event.key === "Home") {
                event.preventDefault();
                items[0]?.focus();
              } else if (event.key === "End") {
                event.preventDefault();
                items.at(-1)?.focus();
              }
            }}
          >
            {PLAN_PRIORITY_ORDER.map((priority) => {
              const selected = priority === currentPriority;
              return (
                <button
                  key={priority}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  disabled={pending}
                  onClick={() => void choosePriority(priority)}
                  className={`type-micro flex h-7 w-full items-center rounded-compact-control px-1.5 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:bg-accent disabled:cursor-wait disabled:opacity-60 ${selected ? "bg-accent" : "hover:bg-muted"}`}
                >
                  <span className={`inline-flex h-5 items-center gap-1.5 rounded-compact-control px-1.5 ${PRIORITY_OPTION_TONE[priority]}`}>
                    <PlanPriorityGlyph priority={priority} size="sm" />
                    <span>{planPriorityLabel(priority)}</span>
                  </span>
                  {selected && (
                    <span aria-hidden="true" className="ml-auto text-muted-foreground">
                      <Icon icon={CheckGlyph} size="xsm" color="inherit" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {failed && (
            <p role="status" className="px-2 pb-1 pt-1 text-[var(--type-hint-size)] text-danger">
              Couldn't update priority. Try again.
            </p>
          )}
        </div>
      )}
      label="Set plan priority"
      width={164}
      placement="below"
      alignment="start"
      isOpen={open}
      onOpenChange={setOpen}
      isEnabled={!pending}
      className="border border-border p-1 shadow-floating"
    >
      <button
        type="button"
        aria-label={`Priority: ${label}. Change priority`}
        title={label}
        className={`-ml-1 flex size-5 items-center justify-center rounded-compact-control outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/70 ${currentPriority === "none" ? "text-muted-foreground" : "text-foreground"}`}
      >
        <PlanPriorityGlyph priority={currentPriority} size="sm" />
      </button>
    </Popover>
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
  const priority: PlanPriority = plan.priority ?? "none";
  const relativeAge = relativeAgeIso(plan.updatedAt);
  const owner = resolvePlanOwner({
    ownerUserId: plan.ownerUserId,
    harness: detail?.harness ?? null,
    member: membersByUserId[plan.ownerUserId] ?? null,
    currentUser: user ? {
      userId: user.id,
      displayName: user.fullName?.trim() || user.username?.trim() || "",
      avatarUrl: user.imageUrl ?? "",
    } : null,
  });

  const ariaLabel = [
    `Open ${unavailable ? "archived " : ""}plan ${plan.title}`,
    laneTitle,
    priority !== "none" ? `${planPriorityLabel(priority)} priority` : null,
    progress?.label,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div
      ref={node}
      className={`group relative rounded-card border border-border px-3 pb-3 pt-2.5 transition-[border-color,background-color] duration-(--duration-fast) hover:border-border-strong ${unavailable ? "bg-muted/30 hover:bg-muted/45" : "bg-card hover:bg-accent/40"}`}
    >
      {/* A native button owns the whole card action. The progress ring is a
          sibling rather than a focusable child of a button, which keeps both
          controls valid and lets the ring expose its own tooltip on focus. */}
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={onOpen}
        className="absolute inset-0 z-0 cursor-pointer rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 active:bg-accent"
      />
      <div className="pointer-events-none relative z-10">
        {/* Priority and plan key are one identity cluster. Repository is the only
            item that owns the opposite edge, so the row stays compact and level. */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="pointer-events-auto shrink-0">
              <PriorityPicker plan={plan} readOnly={unavailable} />
            </div>
            <span className="type-micro font-mono tracking-[-0.01em] text-kanban-micro-foreground">
              {planKey}
            </span>
          </div>
          <div className="type-micro ml-auto min-w-0 text-right text-kanban-micro-foreground">
            {unavailable ? (
              <span className="inline-flex items-center gap-1 rounded-pill bg-muted px-1.5 py-0.5 text-muted-foreground">
                <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
                Archived
              </span>
            ) : showRepository && plan.repositoryName && (
              <span className="block max-w-full truncate">{plan.repositoryName}</span>
            )}
          </div>
        </div>

        <h3 className="mt-1.5 line-clamp-2 text-[13px] font-semibold leading-[1.35] tracking-[-0.01em] text-foreground">
          {plan.title}
        </h3>

        {summary && (
          <p className="mt-1 truncate text-[var(--type-caption-size)] leading-(--type-caption-line-height) text-muted-foreground">
            {summary}
          </p>
        )}

        <div className="type-micro mt-2.5 flex items-center gap-2 text-muted-foreground">
          {owner.name && (
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <OwnerAvatar owner={owner} />
              <span className="truncate" title={owner.name}>{owner.name}</span>
            </div>
          )}
          {!owner.name && <span aria-hidden="true" className="flex-1" />}
          {progress && (
            <div className="pointer-events-auto">
              <SubPlanProgressRing progress={progress} />
            </div>
          )}
          <span
            title={`Updated ${relativeAge}`}
            className="shrink-0 tabular-nums"
          >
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
        <span className="text-[var(--type-hint-size)] tabular-nums text-muted-foreground">
          {plans.length}
        </span>
      </header>

      <div className="kanban-scroller min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {plans.length === 0 ? (
          <p className="pt-1 text-[var(--type-hint-size)] leading-(--type-hint-line-height) text-muted-foreground">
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
