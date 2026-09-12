import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useOrganization } from "../../shared/OrganizationProvider.js";
import {
  execBindPlanWorktree,
  execListPlanWorktreeBindings,
  execScanWorktreePlans,
  type WorktreePlan,
  execRecoverPlanWorktreeBindings,
  reviewReconcile,
  listHarnessConversationPage,
  organizationMembersList,
  planCreate,
  planGet,
  planList,
  planSetPriority,
  notificationsReconcile,
} from "../../shared/ipc.js";
import type { OrganizationMember } from "../../shared/organization-types.js";
import { PLANS_SOURCE, planConditions } from "../notifications/plan-conditions.js";
import type { ServiceError } from "../../shared/operations.js";
import type {
  CreatePlanInput,
  PlanDetail,
  PlanPriority,
  RemotePlan,
  RemoteSubPlan,
} from "../../shared/plan-types.js";

/** Load state for the org-scoped plan index the Artifacts library reads. */
export type PlansStatus = "idle" | "loading" | "ready" | "error";

// The index can hold more plans than one page, so the whole org is loaded by
// following the keyset cursor. The page count is bounded so a misbehaving or
// hostile server can never spin the loader forever.
const PLAN_PAGE_SIZE = 100;
const MAX_PLAN_PAGES = 50; // hard ceiling of 5,000 plans per load

// The board's list read model has no description and no checklist counts, so a
// card upgrades itself from the plan detail that `planGet` already returns.
// Detail is fetched only for cards that are actually on screen, through a queue
// with this ceiling, so a 200-plan board issues a handful of requests for the
// ~15 visible cards rather than 200. Raising this trades server load for a
// marginally faster fill of a screen the user is already reading.
const DETAIL_CONCURRENCY = 4;
const MEMBER_PAGE_SIZE = 100;
const MAX_MEMBER_PAGES = 50; // hard ceiling of 5,000 members per organization load

/** What a Kanban card needs beyond the list row, cached per plan version. */
export interface PlanCardDetail {
  /** The plan version this detail was read at. A newer version invalidates it. */
  version: number;
  /** Confirmed plan body, when the plan has one. */
  body: string | null;
  subPlans: RemoteSubPlan[];
  /** Harness attribution, when the plan is bound to a device-local thread or review. */
  harness: { id: string; name: string } | null;
  /** Count of comments on this plan. */
  commentsCount?: number;
  /** High-level review verdict or status for this plan. */
  reviewState?: "in_review" | "approved" | "changes_requested" | "open" | null;
}

interface CardDetailRequest {
  organizationId: string;
  /** Monotonic scope identity. Prevents stale async work crossing organizations. */
  epoch: number;
  plan: RemotePlan;
}

/** Device-local link from a plan to the worktree that owns its `.exec` files.
 *  This never leaves the device: the cloud stores only portable facts. */
export interface PlanWorktreeBinding {
  planId: string;
  repositoryId: string | null;
  worktreePath: string;
  slug: string;
  threadId: string | null;
}

interface CadenceContextValue {
  /** The active organization id, or null before the workspace gate resolves. */
  organizationId: string | null;
  /** Real, org-scoped plans from the cloud index (content truth is disk). */
  plans: RemotePlan[];
  plansStatus: PlansStatus;
  plansError: ServiceError | null;
  /** Re-read the plan index. Safe to call from a retry affordance. */
  refreshPlans: () => Promise<void>;
  /** Create a plan and merge it into the index. Idempotent by the client id. */
  createPlan: (input: CreatePlanInput) => Promise<RemotePlan>;
  /** Fetch one plan with its checklist. */
  getPlanDetail: (planId: string) => Promise<PlanDetail>;
  /** Record the device-local worktree a freshly created plan lives in. */
  bindPlanWorktree: (planId: string, binding: PlanWorktreeBinding) => Promise<void>;
  /** Bind a plan to its registered repository for read-only planning. */
  bindPlanRepository: (
    planId: string,
    binding: Omit<PlanWorktreeBinding, "threadId"> & { threadId: null },
  ) => void;
  /** Look up a plan's device-local worktree binding, if known this session. */
  getPlanBinding: (planId: string) => PlanWorktreeBinding | null;
  /** Find the plan bound to a worktree/thread this session, if any. */
  getPlanByThread: (threadId: string) => { planId: string; binding: PlanWorktreeBinding } | null;
  /** Cached card detail for a plan, or null until it has been hydrated. */
  planCardDetail: (plan: RemotePlan) => PlanCardDetail | null;
  /** Ask for a plan's card detail. Safe to call on every render: it is
   *  deduplicated, version-aware, and bounded. */
  requestPlanCardDetail: (plan: RemotePlan) => void;
  /** Persist one owner-selected triage priority and merge the authoritative row. */
  setPlanPriority: (planId: string, priority: PlanPriority, expectedVersion: number) => Promise<void>;
  /** Organization members by user id, for owner attribution. Empty until the
   *  one-per-organization fetch resolves; never blocks the board. */
  membersByUserId: Record<string, OrganizationMember>;
}

const CadenceContext = createContext<CadenceContextValue | null>(null);

function asServiceError(error: unknown): ServiceError {
  if (error && typeof error === "object" && "code" in error && "message" in error) {
    return error as ServiceError;
  }
  return {
    code: "cloud_unavailable",
    message: "Couldn't load plans. Try again.",
    retryable: true,
  } as ServiceError;
}

export function CadenceProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const { active } = useOrganization();
  const organizationId = active?.id ?? null;
  const organizationIdRef = useRef(organizationId);
  organizationIdRef.current = organizationId;

  const [plans, setPlans] = useState<RemotePlan[]>([]);
  // Keep the data's source scope alongside it. A newly selected organization
  // renders before its fetch effect runs, so exposing the previous scope's
  // plans even for that one frame would leak one workspace into another.
  const [plansScope, setPlansScope] = useState<string | null>(null);
  const [plansStatus, setPlansStatus] = useState<PlansStatus>("idle");
  const [plansError, setPlansError] = useState<ServiceError | null>(null);
  const [plansErrorScope, setPlansErrorScope] = useState<string | null>(null);
  // A monotonic token discards a late load that belongs to a previous org, so
  // switching workspaces can never show another workspace's plans.
  const loadToken = useRef(0);

  const refreshPlans = useCallback(async (): Promise<void> => {
    if (!organizationId) return;
    const token = ++loadToken.current;
    setPlansStatus("loading");
    setPlansError(null);
    setPlansErrorScope(null);
    try {
      // Deduplicate by id: a plan updated mid-pagination can shift between the
      // keyset pages, so a Map keyed by id guarantees each plan appears once.
      const byId = new Map<string, RemotePlan>();
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PLAN_PAGES; page += 1) {
        const result = await planList(organizationId, {
          cursor,
          limit: PLAN_PAGE_SIZE,
        });
        // A newer load (or a create) started while this one was in flight;
        // discard these results rather than clobbering fresher state.
        if (token !== loadToken.current) return;
        for (const plan of result.plans) byId.set(plan.id, plan);
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      const loaded = [...byId.values()];
      setPlans(loaded);
      setPlansScope(organizationId);
      setPlansStatus("ready");
      // The index answered, so the inbox can be told what is open - including
      // that nothing is. Only reachable from the success path: reconciling
      // after a failed read would clear a workspace's plan alerts on a blip.
      void notificationsReconcile(PLANS_SOURCE, planConditions(loaded)).catch(
        // An inbox that could not be updated is a stale count, corrected by the
        // next read. It must never fail loading the plans somebody asked for.
        () => undefined,
      );
    } catch (error) {
      if (token !== loadToken.current) return;
      setPlansError(asServiceError(error));
      setPlansErrorScope(organizationId);
      setPlansStatus("error");
    }
  }, [organizationId]);

  useEffect(() => {
    if (!organizationId) {
      // No cloud context: keep the index empty and quiet rather than firing a
      // request that cannot succeed.
      setPlans([]);
      setPlansScope(null);
      setPlansStatus("idle");
      setPlansError(null);
      setPlansErrorScope(null);
      loadToken.current += 1;
      return;
    }
    void refreshPlans();
  }, [organizationId, refreshPlans]);

  const createPlan = useCallback(
    async (input: CreatePlanInput): Promise<RemotePlan> => {
      if (!organizationId) throw asServiceError(null);
      const { plan } = await planCreate(organizationId, input);
      // Invalidate any in-flight list load so a page set captured before this
      // create landed cannot overwrite the fresh plan back out of the index.
      loadToken.current += 1;
      // Merge idempotently: replace an existing entry with the same id.
      setPlans((current) => [plan, ...current.filter((item) => item.id !== plan.id)]);
      setPlansScope(organizationId);
      setPlansStatus("ready");
      setPlansError(null);
      setPlansErrorScope(null);
      return plan;
    },
    [organizationId],
  );

  const getPlanDetail = useCallback(
    async (planId: string): Promise<PlanDetail> => {
      if (!organizationId) throw asServiceError(null);
      return planGet(organizationId, planId);
    },
    [organizationId],
  );

  // Device-local plan -> worktree bindings for this session. They never leave the
  // device; the cloud keeps only portable facts. This is state, not a ref, so
  // consumers re-render when a binding is recorded or recovered - otherwise the
  // editor could stay read-only and the Plan tab hidden until an unrelated
  // render happened to observe the late hydration.
  const [bindings, setBindings] = useState<Record<string, PlanWorktreeBinding>>({});

  // What is actually checked out, which is a different question from what this
  // device recorded. A binding row exists only when this device started the
  // work, and recovery deliberately drops a plan that appears in two worktrees,
  // so a person can be plainly working inside a plan that has no row at all.
  // The checkout is the honest answer and it needs no migration to be right.
  const [worktreePlans, setWorktreePlans] = useState<WorktreePlan[]>([]);
  useEffect(() => {
    let active = true;
    void execScanWorktreePlans()
      .then((found) => {
        if (active) setWorktreePlans(found);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const bindPlanWorktree = useCallback(async (planId: string, binding: PlanWorktreeBinding) => {
    if (!binding.threadId) throw new Error("A repository thread is required for this binding.");
    await execBindPlanWorktree(planId, binding.threadId, binding.worktreePath);
    setBindings((current) => ({ ...current, [planId]: binding }));
  }, []);
  const bindPlanRepository = useCallback((
    planId: string,
    binding: Omit<PlanWorktreeBinding, "threadId"> & { threadId: null },
  ): void => {
    setBindings((current) => ({ ...current, [planId]: binding }));
  }, []);

  // Answer anything a previous application process left open, once, and not
  // from a plan page. Recovery that depends on which surface a person happens
  // to open is recovery that never runs for the person who closed the tab.
  useEffect(() => {
    void reviewReconcile().catch(() => undefined);
  }, []);

  useEffect(() => {
    let active = true;
    void execRecoverPlanWorktreeBindings()
      .catch(() => undefined)
      .then(() => execListPlanWorktreeBindings())
      .then((saved) => {
        if (!active) return;
        const hydrated: Record<string, PlanWorktreeBinding> = {};
        for (const binding of saved) hydrated[binding.planId] = {
          planId: binding.planId,
          repositoryId: null,
          worktreePath: binding.worktreePath,
          threadId: binding.threadId,
          slug: binding.slug ?? "",
        };
        setBindings(hydrated);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const getPlanBinding = useCallback(
    (planId: string): PlanWorktreeBinding | null => bindings[planId] ?? null,
    [bindings],
  );
  const getPlanByThread = useCallback(
    (threadId: string): { planId: string; binding: PlanWorktreeBinding } | null => {
      // A recorded binding wins: it names the plan exactly and carries the
      // worktree this device chose.
      for (const [planId, binding] of Object.entries(bindings)) {
        if (binding.threadId === threadId) return { planId, binding };
      }
      // Otherwise ask the worktree. One plan checked out is unambiguous; more
      // than one is not, and naming the wrong plan is worse than naming none.
      const checkedOut = worktreePlans.filter((found) => found.threadId === threadId);
      if (checkedOut.length !== 1) return null;
      const found = checkedOut[0]!;
      const plan = found.planId
        ? plans.find((candidate) => candidate.id === found.planId)
        : plans.find((candidate) => candidate.slug === found.slug);
      if (!plan) return null;
      return {
        planId: plan.id,
        binding: {
          planId: plan.id,
          repositoryId: null,
          worktreePath: found.worktreePath,
          threadId,
          slug: found.slug,
        },
      };
    },
    [bindings, worktreePlans, plans],
  );

  // --- card detail hydration -------------------------------------------------
  // Cards call `requestPlanCardDetail` when they enter the viewport. Requests
  // are deduplicated by plan id, capped at DETAIL_CONCURRENCY in flight, and
  // cached keyed by the plan's `version`, which the server already increments on
  // every mutation - so a stale summary or check count self-invalidates with no
  // polling. Failure is silent: the card keeps its fallback line and hides its
  // ring, and the next time it scrolls into view the request is retried.
  const [cardDetails, setCardDetails] = useState<Record<string, PlanCardDetail>>({});
  const inFlight = useRef(new Set<string>());
  const queued = useRef<CardDetailRequest[]>([]);
  const detailScope = useRef({ organizationId: null as string | null, epoch: 0 });
  // Update the scope during render, before child effects can request card
  // detail for a newly selected organization. An effect would be too late: a
  // child observer could enqueue the new card under the previous scope first.
  if (detailScope.current.organizationId !== organizationId) {
    detailScope.current = {
      organizationId,
      epoch: detailScope.current.epoch + 1,
    };
  }
  const disposed = useRef(false);
  useEffect(() => {
    disposed.current = false;
    return () => {
      disposed.current = true;
    };
  }, []);

  // Detail belongs to an organization, so a workspace switch must not let a
  // previous org's summaries paint onto the new board. In-flight requests are
  // deliberately retained until they settle so the global concurrency ceiling
  // remains true; their epoch prevents every stale completion from observing or
  // consuming the new scope's queue.
  useEffect(() => {
    setCardDetails({});
  }, [organizationId]);

  // Read inside the async pump, which must see the latest bindings without
  // being re-created (and re-queued) every time one is recorded.
  const bindingsRef = useRef<Record<string, PlanWorktreeBinding>>({});
  useEffect(() => {
    bindingsRef.current = bindings;
  }, [bindings]);

  const pump = useCallback(function pump(): void {
    const scope = detailScope.current;
    if (!scope.organizationId) return;
    while (inFlight.current.size < DETAIL_CONCURRENCY) {
      const next = queued.current.shift();
      if (!next) return;
      // An earlier pump can run after a workspace switch. It must discard stale
      // queue entries rather than call the old organization with a new plan id.
      if (next.epoch !== scope.epoch || next.organizationId !== scope.organizationId) continue;
      const requestKey = `${next.epoch}:${next.plan.id}`;
      if (inFlight.current.has(requestKey)) continue;
      inFlight.current.add(requestKey);

      void (async () => {
        try {
          const detail = await planGet(next.organizationId, next.plan.id);
          // The harness signal is device-local: a plan bound to a worktree thread
          // is being driven by whichever agent owns that thread's conversation.
          // It is the only honest "an agent did this" evidence available without
          // a backend change, so it is read only for bound plans.
          let harness: PlanCardDetail["harness"] = null;
          const binding = bindingsRef.current[next.plan.id];
          if (binding?.threadId) {
            try {
              const page = await listHarnessConversationPage(binding.threadId, null, 1);
              const item = page.items[0];
              if (item?.agentId) {
                harness = { id: item.agentId, name: item.agentDisplayName ?? item.agentId };
              }
            } catch {
              // Attribution is a nicety. A failed lookup falls back to the owner.
            }
          }
          if (!harness) {
            const aiRun = detail.reviewRuns?.find((r) => r.harnessId);
            if (aiRun?.harnessId) {
              harness = { id: aiRun.harnessId, name: aiRun.harnessId };
            } else {
              const aiReviewer = detail.reviewers?.find((r) => r.harnessId);
              if (aiReviewer?.harnessId) {
                harness = { id: aiReviewer.harnessId, name: aiReviewer.harnessId };
              }
            }
          }
          const commentsCount = detail.comments?.length ?? 0;
          const latestReview = detail.reviews?.[detail.reviews.length - 1];
          const hasActiveRun = detail.reviewRuns?.some((r) => r.state === "running" || r.state === "queued");
          const reviewState: PlanCardDetail["reviewState"] = hasActiveRun
            ? "in_review"
            : latestReview?.verdict === "approved"
              ? "approved"
              : latestReview?.verdict === "changes_requested"
                ? "changes_requested"
                : detail.plan.status === "review"
                  ? "in_review"
                  : null;
          const currentScope = detailScope.current;
          if (
            disposed.current ||
            next.epoch !== currentScope.epoch ||
            next.organizationId !== currentScope.organizationId
          ) {
            return;
          }
          setCardDetails((current) => ({
            ...current,
            [next.plan.id]: {
              version: detail.plan.version,
              body: detail.confirmedPlanBody ?? null,
              subPlans: detail.subPlans,
              harness,
              commentsCount,
              reviewState,
            },
          }));
        } catch {
          // Best effort. The card keeps its fallback and retries on next view.
        } finally {
          inFlight.current.delete(requestKey);
          if (!disposed.current) pump();
        }
      })();
    }
  }, []);

  const requestPlanCardDetail = useCallback(
    (plan: RemotePlan) => {
      const scope = detailScope.current;
      if (!scope.organizationId) return;
      const cached = cardDetails[plan.id];
      if (cached && cached.version >= plan.version) return;
      const requestKey = `${scope.epoch}:${plan.id}`;
      if (inFlight.current.has(requestKey)) return;
      if (
        queued.current.some(
          (queuedPlan) => queuedPlan.epoch === scope.epoch && queuedPlan.plan.id === plan.id,
        )
      ) {
        return;
      }
      queued.current.push({
        organizationId: scope.organizationId,
        epoch: scope.epoch,
        plan,
      });
      pump();
    },
    [cardDetails, pump],
  );

  const planCardDetail = useCallback(
    (plan: RemotePlan): PlanCardDetail | null => {
      const cached = cardDetails[plan.id];
      // A superseded detail is worse than none: it would show the previous
      // revision's summary beside the current title.
      return cached && cached.version >= plan.version ? cached : null;
    },
    [cardDetails],
  );

  const setPlanPriority = useCallback(
    async (planId: string, priority: PlanPriority, expectedVersion: number): Promise<void> => {
      const scopeOrganizationId = organizationId;
      if (!scopeOrganizationId) throw asServiceError(null);
      try {
        const detail = await planSetPriority(
          scopeOrganizationId,
          planId,
          priority,
          expectedVersion,
          crypto.randomUUID(),
        );
        // An old mutation must not update a newly selected organization's cache.
        if (organizationIdRef.current !== scopeOrganizationId) return;
        setPlans((current) => current.map((plan) => plan.id === planId ? detail.plan : plan));
        setCardDetails((current) => ({
          ...current,
          [planId]: {
            version: detail.plan.version,
            body: detail.confirmedPlanBody ?? null,
            subPlans: detail.subPlans,
            harness: current[planId]?.harness ?? null,
          },
        }));
      } catch (error) {
        // Preserve the last authoritative priority. A version conflict or a
        // transient failure is reconciled by the normal bounded index refresh.
        if (organizationIdRef.current === scopeOrganizationId) void refreshPlans();
        throw error;
      }
    },
    [organizationId, refreshPlans],
  );

  // --- organization members --------------------------------------------------
  // One bounded, paginated fetch per organization, cached for the session,
  // purely for owner names and avatars. It never gates first paint: the footer
  // stays empty until a real identity resolves.
  const [membersByUserId, setMembersByUserId] = useState<Record<string, OrganizationMember>>({});
  useEffect(() => {
    if (!organizationId) {
      setMembersByUserId({});
      return;
    }
    let active = true;
    setMembersByUserId({});
    void (async () => {
      const byUserId: Record<string, OrganizationMember> = {};
      let cursor: string | undefined;
      for (let pageIndex = 0; pageIndex < MAX_MEMBER_PAGES; pageIndex += 1) {
        const page = await organizationMembersList(organizationId, cursor, MEMBER_PAGE_SIZE);
        if (!active) return;
        for (const member of page.members) byUserId[member.user_id] = member;
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
      }
      if (active) setMembersByUserId(byUserId);
    })()
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [organizationId]);

  const plansAreCurrent = plansScope === organizationId;
  const plansErrorIsCurrent = plansErrorScope === organizationId;
  const visiblePlans = plansAreCurrent ? plans : [];
  const visiblePlansStatus: PlansStatus = !organizationId
    ? "idle"
    : plansErrorIsCurrent
      ? "error"
      : plansAreCurrent
        ? plansStatus
        : "loading";
  const visiblePlansError = plansErrorIsCurrent ? plansError : null;

  const value = useMemo(
    () => ({
      organizationId,
      plans: visiblePlans,
      plansStatus: visiblePlansStatus,
      plansError: visiblePlansError,
      refreshPlans,
      createPlan,
      getPlanDetail,
      bindPlanWorktree,
      bindPlanRepository,
      getPlanBinding,
      getPlanByThread,
      planCardDetail,
      requestPlanCardDetail,
      setPlanPriority,
      membersByUserId,
    }),
    [
      organizationId,
      visiblePlans,
      visiblePlansStatus,
      visiblePlansError,
      refreshPlans,
      createPlan,
      getPlanDetail,
      bindPlanWorktree,
      bindPlanRepository,
      getPlanBinding,
      getPlanByThread,
      planCardDetail,
      requestPlanCardDetail,
      setPlanPriority,
      membersByUserId,
    ],
  );
  return (
    <CadenceContext.Provider value={value}>{children}</CadenceContext.Provider>
  );
}

export function useCadence(): CadenceContextValue {
  const value = useContext(CadenceContext);
  if (!value) throw new Error("useCadence must be used inside CadenceProvider");
  return value;
}
