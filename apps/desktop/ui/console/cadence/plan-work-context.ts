/**
 * Resolving "what is this agent working on right now".
 *
 * Four surfaces ask that question - the workspace strip, the transcript
 * delimiter, the Plan rail, and the Canvas checklist - and they must never
 * disagree. So the join happens exactly once, here, and all four render its
 * output.
 *
 * Everything in this file is a pure function of facts that already exist:
 * the plan's checklist, the agent's declaration, and the conversation's
 * lifecycle state. Nothing is stored, which is why reopening the app recovers
 * the right answer with no reconciliation step.
 */
import type {
  CurrentTaskDeclaration,
  PlanWorkContext,
  PlanWorkState,
  PlanWorkTask,
  RemoteSubPlan,
} from "../../shared/plan-types.js";

/**
 * One conversation in the plan's worktree, joined from current Host-epoch
 * identity and durable display metadata.
 *
 * Deliberately not derived from open tabs. Dismissing a chat tab detaches a view
 * and explicitly does not end the conversation, so a tab-derived answer reports
 * a running agent as stopped the moment someone tidies their workspace.
 */
export interface PlanConversation {
  /** Whether the conversation still has a live coding session behind it. */
  isLive: boolean;
  activity: ConversationActivity;
  /** Resolved harness name, or null when Exec has never seen its catalog. */
  agentDisplayName: string | null;
  /** Epoch millis. Breaks ties when a worktree holds several conversations. */
  updatedAt: number;
}

export type ConversationActivity = 'working' | 'preparing' | 'needs_attention' | 'idle';

/**
 * Ordered by how much the conversation is doing, so a worktree holding several
 * conversations is summarised by its busiest one rather than an arbitrary one.
 */
const ACTIVITY_RANK: Record<ConversationActivity, number> = {
  working: 4,
  preparing: 3,
  needs_attention: 2,
  idle: 1,
};

/**
 * The conversation that speaks for this worktree, or null when none is live.
 *
 * Busiest first, then most recently updated. An inactive conversation is never
 * chosen: it cannot be the one advancing the plan.
 */
export function speakingConversation(
  conversations: readonly PlanConversation[],
): PlanConversation | null {
  let best: PlanConversation | null = null;
  for (const conversation of conversations) {
    if (!conversation.isLive) continue;
    if (best === null) {
      best = conversation;
      continue;
    }
    const rank = ACTIVITY_RANK[conversation.activity] ?? 0;
    const bestRank = ACTIVITY_RANK[best.activity] ?? 0;
    if (rank > bestRank || (rank === bestRank && conversation.updatedAt > best.updatedAt)) {
      best = conversation;
    }
  }
  return best;
}

export interface PlanWorkInput {
  planId: string;
  planTitle: string;
  slug: string;
  subPlans: readonly RemoteSubPlan[];
  declaration: CurrentTaskDeclaration | null;
  /** Every conversation in the plan's worktree, from the durable index. */
  conversations: readonly PlanConversation[];
}

/**
 * Decide what to show.
 *
 * The rules that matter, in the order they are applied:
 *
 * - No declaration and no live conversation is not "stopped", it is "nothing to
 *   say". The strip does not render, because a plan worktree sitting idle is the
 *   normal state of most worktrees and does not deserve chrome.
 * - A declaration naming a task that is no longer in the plan is *drift*, and
 *   drift falls back to preparation. Naming a task that no longer exists is
 *   worse than naming none.
 * - A declaration naming a task that is already done is ignored. The checkbox
 *   and its evidence own completion, and a stale declaration cannot un-finish
 *   anything.
 * - A conversation that ended never advances or completes a task. It only stops
 *   being live.
 */
export function resolvePlanWorkContext(input: PlanWorkInput): PlanWorkContext | null {
  const live = speakingConversation(input.conversations);
  const ordered = [...input.subPlans].sort((a, b) => a.position - b.position);
  const completedCount = ordered.filter((sub) => sub.status === "done").length;

  const declared = input.declaration;
  const declaredSub = declared
    ? ordered.find((sub) => sub.execTaskId === declared.execTaskId)
    : undefined;

  // A declaration we cannot honour: the task is gone from the confirmed plan, or
  // it has already been settled as done by the evidence rule.
  const drifted = declared !== null && declaredSub === undefined;
  const usable = declaredSub !== undefined && declaredSub.status !== "done" ? declaredSub : undefined;

  if (!usable && !live) return null;

  const currentTask: PlanWorkTask | null = usable
    ? { execTaskId: usable.execTaskId, title: usable.title }
    : null;

  // Next is the first unfinished task after the current one. During preparation
  // there is no "after", and the design does not show Next without a Current.
  const nextTask: PlanWorkTask | null = usable
    ? (() => {
        const at = ordered.indexOf(usable);
        const found = ordered
          .slice(at + 1)
          .find((sub) => sub.status !== "done");
        return found ? { execTaskId: found.execTaskId, title: found.title } : null;
      })()
    : null;

  return {
    planId: input.planId,
    planTitle: input.planTitle,
    slug: input.slug,
    // The agent that owns the work, not whichever tab happened to be first.
    agentLabel: live?.agentDisplayName ?? '',
    state: resolveState({ hasTask: usable !== undefined, declared, live }),
    drifted,
    currentTask,
    nextTask,
    completedCount,
    totalCount: ordered.length,
    blockedNote: usable && declared?.status === "blocked" ? declared.note : null,
  };
}

function resolveState({
  hasTask,
  declared,
  live,
}: {
  hasTask: boolean;
  declared: CurrentTaskDeclaration | null;
  live: PlanConversation | null;
}): PlanWorkState {
  if (!live) return hasTask ? "stopped" : "preparing";
  if (hasTask && declared?.status === "blocked") return "blocked";
  if (!hasTask) return "preparing";
  switch (live.activity) {
    case "working":
    case "preparing":
      return "working";
    // Something in the conversation is actually addressed to the person: an
    // approval, or a question.
    case "needs_attention":
      return "waiting";
    // The turn ended with nothing pending. Saying "needs your input" here would
    // invent a question that was never asked, and saying "working" would be a
    // plain lie, so the honest answer is that the agent is doing nothing.
    case "idle":
    default:
      return "idle";
  }
}

/**
 * One plain sentence describing the current work.
 *
 * Composed in one place so the visible text, the accessible name of a truncated
 * row, and the live-region announcement can never drift from each other.
 */
export function planWorkSentence(context: PlanWorkContext): string {
  const agent = context.agentLabel || "The agent";
  const task = context.currentTask;
  const head = task
    ? `${context.planTitle} / ${task.execTaskId} ${task.title}`
    : context.planTitle;

  switch (context.state) {
    case "preparing":
      return context.drifted
        ? `${head} · The plan changed. ${agent} is getting ready.`
        : `${head} · ${agent} is getting the plan ready`;
    case "working":
      return `${head} · ${agent} working`;
    case "waiting":
      return `${head} · ${agent} needs your input`;
    case "idle":
      return `${head} · ${agent} is idle`;
    case "blocked":
      return context.blockedNote
        ? `${head} · Blocked · ${context.blockedNote}`
        : `${head} · Blocked`;
    case "stopped":
      return `${head} · Agent stopped`;
  }
}

/** The short state phrase on its own, for the rail and the checklist annotation,
 *  where the plan and task titles are already on screen. */
export function planWorkStatePhrase(context: PlanWorkContext): string {
  switch (context.state) {
    case "preparing":
      return "getting ready";
    case "working":
      return "working";
    case "waiting":
      return "needs your input";
    case "idle":
      return "idle";
    case "blocked":
      return "blocked";
    case "stopped":
      return "stopped";
  }
}
