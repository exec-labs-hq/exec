import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { execReadCurrentTask } from "../../shared/ipc.js";
import type {
  CurrentTaskDeclaration,
  PlanDetail,
  PlanWorkContext,
} from "../../shared/plan-types.js";
import { useCadence } from "./CadenceProvider.js";
import { readPlanConversations } from "./plan-conversations.js";
import {
  resolvePlanWorkContext,
  speakingConversation,
  type PlanConversation,
} from "./plan-work-context.js";

/**
 * The same gentle cadence the Plan rail uses while an agent is working. Reusing
 * it keeps the app to one rhythm rather than inventing a second one.
 */
const ACTIVE_REFRESH_MS = 5_000;

/**
 * A resting worktree still has to notice when it stops resting.
 *
 * Polling used to stop entirely once nothing was live, which was cheap and
 * wrong: starting a new run in the same worktree left the strip saying the old
 * agent had stopped until the person switched threads and back. The explicit
 * wake below covers the action a person takes deliberately; this covers
 * everything else, at a cadence that costs almost nothing.
 */
const RESTING_REFRESH_MS = 30_000;

interface PlanWorkSnapshot {
  detail: PlanDetail;
  declaration: CurrentTaskDeclaration | null;
  conversations: PlanConversation[];
}

/**
 * Resolve the current plan work for one workspace thread.
 *
 * Returns null whenever there is nothing honest to say: no plan bound to the
 * thread, or a plan sitting idle with no declaration and no live conversation.
 *
 * This hook is strictly a reader. It must never reach the progress-area ingest,
 * because that path settles checkboxes and evidence into `sub_plans` and writes
 * observation history. Merely looking at a workspace may not change what the
 * plan says is done.
 */
export function usePlanWorkContext({
  threadId,
  wakeToken = 0,
}: {
  threadId: string | null;
  /**
   * Bumped by the composition root when it has just done something that changes
   * the answer - starting a plan run, most of all - so the strip is correct
   * immediately rather than at the next tick.
   */
  wakeToken?: number;
}): PlanWorkContext | null {
  const { organizationId, getPlanByThread, getPlanDetail } = useCadence();
  const bound = threadId ? getPlanByThread(threadId) : null;
  const planId = bound?.planId ?? null;
  const slug = bound?.binding.slug ?? "";
  const worktreePath = bound?.binding.worktreePath ?? "";

  /**
   * Everything a request depends on. A result is committed only if this still
   * matches, because a read for one plan must never be allowed to land in
   * another plan's view when someone switches while it is in flight.
   */
  const requestKey =
    organizationId && planId && slug && worktreePath && threadId
      ? `${organizationId}|${planId}|${slug}|${worktreePath}|${threadId}`
      : null;

  const [snapshot, setSnapshot] = useState<{ key: string; value: PlanWorkSnapshot } | null>(null);
  const currentKey = useRef<string | null>(requestKey);
  currentKey.current = requestKey;
  const inFlight = useRef(false);

  const sync = useCallback(async (): Promise<void> => {
    const key = currentKey.current;
    if (!key || !organizationId || !planId || !threadId || inFlight.current) return;
    inFlight.current = true;
    try {
      const [read, detail, conversations] = await Promise.all([
        execReadCurrentTask(slug, worktreePath),
        getPlanDetail(planId),
        readPlanConversations(threadId),
      ]);
      // The identity that was current when this started may not be current now.
      if (currentKey.current !== key) return;
      setSnapshot((previous) => {
        const carried = previous?.key === key ? previous.value : null;
        return {
          key,
          value: {
            detail,
            // A rejected read carries a reason and no declaration. Disk is
            // momentarily unreadable or half-written, not the agent giving up
            // its task, so the last understood answer stays on screen.
            declaration:
              read.declaration !== null || read.reason === null
                ? read.declaration
                : (carried?.declaration ?? null),
            conversations,
          },
        };
      });
    } catch {
      // Leave the last good view in place; the next tick retries.
    } finally {
      inFlight.current = false;
    }
  }, [organizationId, planId, threadId, slug, worktreePath, getPlanDetail]);

  // Two speeds rather than an on/off gate. A resting worktree is the normal
  // state of most worktrees and does not deserve a five-second heartbeat, but it
  // still has to notice a session starting, and it cannot be left with no way
  // back other than a thread switch.
  const live = useMemo(
    () => speakingConversation(snapshot?.value.conversations ?? []) !== null,
    [snapshot],
  );
  useEffect(() => {
    if (!requestKey) return;
    void sync();
    const timer = window.setInterval(
      () => void sync(),
      live ? ACTIVE_REFRESH_MS : RESTING_REFRESH_MS,
    );
    return () => window.clearInterval(timer);
  }, [requestKey, live, sync, wakeToken]);

  return useMemo(() => {
    if (!planId || !requestKey || snapshot?.key !== requestKey) return null;
    const { detail, declaration, conversations } = snapshot.value;
    return resolvePlanWorkContext({
      planId,
      planTitle: detail.plan.title,
      slug,
      subPlans: detail.subPlans,
      declaration,
      conversations,
    });
  }, [planId, requestKey, snapshot, slug]);
}

/**
 * The active plan work, shared with surfaces outside the workspace column.
 *
 * The Plan Canvas is a separate destination but asks the same question, and it
 * must not answer it differently. Rather than give it a second, weaker
 * resolution path - one with no view of conversation lifecycle, which could only
 * ever guess at the state - it reads the object the workspace already resolved.
 *
 * Consumers must check `planId` before rendering: the value describes the active
 * worktree's plan, which is not necessarily the plan being viewed.
 */
const ActivePlanWork = createContext<PlanWorkContext | null>(null);

export function ActivePlanWorkProvider({
  value,
  children,
}: {
  value: PlanWorkContext | null;
  children: React.ReactNode;
}): React.JSX.Element {
  return <ActivePlanWork.Provider value={value}>{children}</ActivePlanWork.Provider>;
}

/** The active plan work when it describes `planId`, otherwise null. */
export function usePlanWorkFor(planId: string): PlanWorkContext | null {
  const value = useContext(ActivePlanWork);
  return value?.planId === planId ? value : null;
}
