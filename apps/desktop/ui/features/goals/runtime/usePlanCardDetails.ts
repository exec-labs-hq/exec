import { useCallback, useEffect, useRef, useState } from "react";
import { listHarnessConversationPage } from "../../../platform/tauri/harness/conversations.js";
import { planGet } from "../api.js";
import type { PlanDetail, RemotePlan } from "../model/contracts.js";
import type { PlanCardDetail, PlanWorktreeBinding } from "../model/runtime.js";

const DETAIL_CONCURRENCY = 4;

interface CardDetailRequest {
  organizationId: string;
  epoch: number;
  plan: RemotePlan;
}

export function usePlanCardDetails(
  organizationId: string | null,
  bindings: Record<string, PlanWorktreeBinding>,
) {
  const [cardDetails, setCardDetails] = useState<Record<string, PlanCardDetail>>({});
  const inFlight = useRef(new Set<string>());
  const queued = useRef<CardDetailRequest[]>([]);
  const detailScope = useRef({ organizationId: null as string | null, epoch: 0 });
  if (detailScope.current.organizationId !== organizationId) {
    detailScope.current = { organizationId, epoch: detailScope.current.epoch + 1 };
  }
  const disposed = useRef(false);
  useEffect(() => {
    disposed.current = false;
    return () => { disposed.current = true; };
  }, []);
  useEffect(() => { setCardDetails({}); }, [organizationId]);

  const bindingsRef = useRef<Record<string, PlanWorktreeBinding>>({});
  useEffect(() => { bindingsRef.current = bindings; }, [bindings]);

  const pump = useCallback(function pump(): void {
    const scope = detailScope.current;
    if (!scope.organizationId) return;
    while (inFlight.current.size < DETAIL_CONCURRENCY) {
      const next = queued.current.shift();
      if (!next) return;
      if (next.epoch !== scope.epoch || next.organizationId !== scope.organizationId) continue;
      const requestKey = `${next.epoch}:${next.plan.id}`;
      if (inFlight.current.has(requestKey)) continue;
      inFlight.current.add(requestKey);
      void (async () => {
        try {
          const detail = await planGet(next.organizationId, next.plan.id);
          const cardDetail = await toCardDetail(detail, bindingsRef.current[next.plan.id]);
          const currentScope = detailScope.current;
          if (
            disposed.current || next.epoch !== currentScope.epoch
            || next.organizationId !== currentScope.organizationId
          ) return;
          setCardDetails((current) => ({ ...current, [next.plan.id]: cardDetail }));
        } catch {
          // Best effort. The card keeps its fallback and retries on next view.
        } finally {
          inFlight.current.delete(requestKey);
          if (!disposed.current) pump();
        }
      })();
    }
  }, []);

  const requestPlanCardDetail = useCallback((plan: RemotePlan) => {
    const scope = detailScope.current;
    if (!scope.organizationId) return;
    const cached = cardDetails[plan.id];
    if (cached && cached.version >= plan.version) return;
    const requestKey = `${scope.epoch}:${plan.id}`;
    if (inFlight.current.has(requestKey)) return;
    if (queued.current.some((queuedPlan) =>
      queuedPlan.epoch === scope.epoch && queuedPlan.plan.id === plan.id,
    )) return;
    queued.current.push({ organizationId: scope.organizationId, epoch: scope.epoch, plan });
    pump();
  }, [cardDetails, pump]);

  const planCardDetail = useCallback((plan: RemotePlan): PlanCardDetail | null => {
    const cached = cardDetails[plan.id];
    return cached && cached.version >= plan.version ? cached : null;
  }, [cardDetails]);

  const updateCardDetail = useCallback((detail: PlanDetail): void => {
    setCardDetails((current) => ({
      ...current,
      [detail.plan.id]: {
        version: detail.plan.version,
        body: detail.confirmedPlanBody ?? null,
        subPlans: detail.subPlans,
        harness: current[detail.plan.id]?.harness ?? null,
      },
    }));
  }, []);

  return { planCardDetail, requestPlanCardDetail, updateCardDetail };
}

async function toCardDetail(
  detail: PlanDetail,
  binding: PlanWorktreeBinding | undefined,
): Promise<PlanCardDetail> {
  let harness: PlanCardDetail["harness"] = null;
  if (binding?.threadId) {
    try {
      const page = await listHarnessConversationPage(binding.threadId, null, 1);
      const item = page.items[0];
      if (item?.agentId) harness = { id: item.agentId, name: item.agentDisplayName ?? item.agentId };
    } catch {
      // Attribution is a nicety. A failed lookup falls back to the owner.
    }
  }
  if (!harness) {
    const aiRun = detail.reviewRuns?.find((run) => run.harnessId);
    const aiReviewer = detail.reviewers?.find((reviewer) => reviewer.harnessId);
    if (aiRun?.harnessId) harness = { id: aiRun.harnessId, name: aiRun.harnessId };
    else if (aiReviewer?.harnessId) harness = { id: aiReviewer.harnessId, name: aiReviewer.harnessId };
  }
  const latestReview = detail.reviews?.[detail.reviews.length - 1];
  const hasActiveRun = detail.reviewRuns?.some((run) => run.state === "running" || run.state === "queued");
  return {
    version: detail.plan.version,
    body: detail.confirmedPlanBody ?? null,
    subPlans: detail.subPlans,
    harness,
    commentsCount: detail.comments?.length ?? 0,
    reviewState: hasActiveRun ? "in_review" : latestReview?.verdict === "approved" ? "approved"
      : latestReview?.verdict === "changes_requested" ? "changes_requested"
        : detail.plan.status === "review" ? "in_review" : null,
  };
}
