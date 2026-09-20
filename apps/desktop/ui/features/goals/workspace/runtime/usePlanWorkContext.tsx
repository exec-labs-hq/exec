import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { execReadCurrentTask } from '../../api/projector.js';
import type { CurrentTaskDeclaration, PlanWorkContext } from '../../model/projector.js';
import type { PlanDetail } from '../../model/contracts.js';
import { useCadence } from '../../provider/CadenceContext.js';
import { readPlanConversations } from './read-plan-conversations.js';
import { resolvePlanWorkContext, speakingConversation, type PlanConversation } from '../model/plan-work-context.js';

const ACTIVE_REFRESH_MS = 5_000;
const RESTING_REFRESH_MS = 30_000;
interface PlanWorkSnapshot { detail: PlanDetail; declaration: CurrentTaskDeclaration | null; conversations: PlanConversation[]; }

/** Reads current plan work without mutating progress or evidence. */
export function usePlanWorkContext({ threadId, wakeToken = 0 }: { threadId: string | null; wakeToken?: number }): PlanWorkContext | null {
  const { organizationId, getPlanByThread, getPlanDetail } = useCadence();
  const bound = threadId ? getPlanByThread(threadId) : null;
  const planId = bound?.planId ?? null;
  const slug = bound?.binding.slug ?? '';
  const worktreePath = bound?.binding.worktreePath ?? '';
  const requestKey = organizationId && planId && slug && worktreePath && threadId ? `${organizationId}|${planId}|${slug}|${worktreePath}|${threadId}` : null;
  const [snapshot, setSnapshot] = useState<{ key: string; value: PlanWorkSnapshot } | null>(null);
  const currentKey = useRef<string | null>(requestKey);
  const inFlight = useRef(false);
  currentKey.current = requestKey;
  const sync = useCallback(async (): Promise<void> => {
    const key = currentKey.current;
    if (!key || !organizationId || !planId || !threadId || inFlight.current) return;
    inFlight.current = true;
    try {
      const [read, detail, conversations] = await Promise.all([execReadCurrentTask(slug, worktreePath), getPlanDetail(planId), readPlanConversations(threadId)]);
      if (currentKey.current !== key) return;
      setSnapshot((previous) => {
        const carried = previous?.key === key ? previous.value : null;
        return { key, value: { detail, declaration: read.declaration !== null || read.reason === null ? read.declaration : (carried?.declaration ?? null), conversations } };
      });
    } catch {
      // Keep the last understood state. The scheduled read retries transient failures.
    } finally { inFlight.current = false; }
  }, [organizationId, planId, threadId, slug, worktreePath, getPlanDetail]);
  const live = useMemo(() => speakingConversation(snapshot?.value.conversations ?? []) !== null, [snapshot]);
  useEffect(() => {
    if (!requestKey) return;
    void sync();
    const timer = window.setInterval(() => void sync(), live ? ACTIVE_REFRESH_MS : RESTING_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [requestKey, live, sync, wakeToken]);
  return useMemo(() => {
    if (!planId || !requestKey || snapshot?.key !== requestKey) return null;
    const { detail, declaration, conversations } = snapshot.value;
    return resolvePlanWorkContext({ planId, planTitle: detail.plan.title, slug, subPlans: detail.subPlans, declaration, conversations });
  }, [planId, requestKey, snapshot, slug]);
}
