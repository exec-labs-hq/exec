import { useCallback, useEffect, useRef, useState } from "react";
import { notificationsReconcile } from "../../notifications/public.js";
import { planCreate, planGet, planList, planSetPriority } from "../api.js";
import { PLANS_SOURCE, planConditions } from "../model/plan-conditions.js";
import { asPlanServiceError, type PlansStatus } from "../model/runtime.js";
import type {
  CreatePlanInput,
  PlanDetail,
  PlanPriority,
  RemotePlan,
} from "../model/contracts.js";
import type { ServiceError } from "../../../platform/tauri/operations.js";

const PLAN_PAGE_SIZE = 100;
const MAX_PLAN_PAGES = 50;

export function usePlansIndex(organizationId: string | null) {
  const organizationIdRef = useRef(organizationId);
  organizationIdRef.current = organizationId;
  const [plans, setPlans] = useState<RemotePlan[]>([]);
  const [plansScope, setPlansScope] = useState<string | null>(null);
  const [plansStatus, setPlansStatus] = useState<PlansStatus>("idle");
  const [plansError, setPlansError] = useState<ServiceError | null>(null);
  const [plansErrorScope, setPlansErrorScope] = useState<string | null>(null);
  const loadToken = useRef(0);

  const refreshPlans = useCallback(async (): Promise<void> => {
    if (!organizationId) return;
    const token = ++loadToken.current;
    setPlansStatus("loading");
    setPlansError(null);
    setPlansErrorScope(null);
    try {
      const byId = new Map<string, RemotePlan>();
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PLAN_PAGES; page += 1) {
        const result = await planList(organizationId, { cursor, limit: PLAN_PAGE_SIZE });
        if (token !== loadToken.current) return;
        for (const plan of result.plans) byId.set(plan.id, plan);
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      const loaded = [...byId.values()];
      setPlans(loaded);
      setPlansScope(organizationId);
      setPlansStatus("ready");
      void notificationsReconcile(PLANS_SOURCE, planConditions(loaded)).catch(() => undefined);
    } catch (error) {
      if (token !== loadToken.current) return;
      setPlansError(asPlanServiceError(error));
      setPlansErrorScope(organizationId);
      setPlansStatus("error");
    }
  }, [organizationId]);

  useEffect(() => {
    if (!organizationId) {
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

  const createPlan = useCallback(async (input: CreatePlanInput): Promise<RemotePlan> => {
    if (!organizationId) throw asPlanServiceError(null);
    const { plan } = await planCreate(organizationId, input);
    loadToken.current += 1;
    setPlans((current) => [plan, ...current.filter((item) => item.id !== plan.id)]);
    setPlansScope(organizationId);
    setPlansStatus("ready");
    setPlansError(null);
    setPlansErrorScope(null);
    return plan;
  }, [organizationId]);

  const getPlanDetail = useCallback(async (planId: string): Promise<PlanDetail> => {
    if (!organizationId) throw asPlanServiceError(null);
    return planGet(organizationId, planId);
  }, [organizationId]);

  const setPlanPriority = useCallback(
    async (
      planId: string,
      priority: PlanPriority,
      expectedVersion: number,
      onDetail: (detail: PlanDetail) => void,
    ): Promise<void> => {
      const scopeOrganizationId = organizationId;
      if (!scopeOrganizationId) throw asPlanServiceError(null);
      try {
        const detail = await planSetPriority(
          scopeOrganizationId, planId, priority, expectedVersion, crypto.randomUUID(),
        );
        if (organizationIdRef.current !== scopeOrganizationId) return;
        setPlans((current) => current.map((plan) => plan.id === planId ? detail.plan : plan));
        onDetail(detail);
      } catch (error) {
        if (organizationIdRef.current === scopeOrganizationId) void refreshPlans();
        throw error;
      }
    },
    [organizationId, refreshPlans],
  );

  const plansAreCurrent = plansScope === organizationId;
  const plansErrorIsCurrent = plansErrorScope === organizationId;
  const visiblePlans = plansAreCurrent ? plans : [];
  const visiblePlansStatus: PlansStatus = !organizationId
    ? "idle"
    : plansErrorIsCurrent ? "error" : plansAreCurrent ? plansStatus : "loading";
  const visiblePlansError = plansErrorIsCurrent ? plansError : null;

  return {
    sourcePlans: plans,
    plans: visiblePlans,
    plansStatus: visiblePlansStatus,
    plansError: visiblePlansError,
    refreshPlans,
    createPlan,
    getPlanDetail,
    setPlanPriority,
    setPlans,
  };
}
