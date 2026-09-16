import type { CurrentTaskDeclaration, PlanWorkContext, PlanWorkState } from '../../model/projector.js';
import type { RemoteSubPlan } from '../../model/contracts.js';

export type ConversationActivity = 'working' | 'preparing' | 'needs_attention' | 'idle';

export interface PlanConversation {
  isLive: boolean;
  activity: ConversationActivity;
  agentDisplayName: string | null;
  updatedAt: number;
}

export interface PlanWorkInput {
  planId: string;
  planTitle: string;
  slug: string;
  subPlans: readonly RemoteSubPlan[];
  declaration: CurrentTaskDeclaration | null;
  conversations: readonly PlanConversation[];
}

export function speakingConversation(conversations: readonly PlanConversation[]): PlanConversation | null {
  let best: PlanConversation | null = null;
  for (const conversation of conversations) {
    if (!conversation.isLive) continue;
    if (!best || rank(conversation) > rank(best) || (rank(conversation) === rank(best) && conversation.updatedAt > best.updatedAt)) best = conversation;
  }
  return best;
}

export function resolvePlanWorkContext(input: PlanWorkInput): PlanWorkContext | null {
  const live = speakingConversation(input.conversations);
  const ordered = [...input.subPlans].sort((left, right) => left.position - right.position);
  const declared = input.declaration;
  const declaredSub = declared ? ordered.find((sub) => sub.execTaskId === declared.execTaskId) : undefined;
  const usable = declaredSub?.status !== 'done' ? declaredSub : undefined;
  if (!usable && !live) return null;
  const currentTask = usable ? { execTaskId: usable.execTaskId, title: usable.title } : null;
  const nextTask = usable ? ordered.slice(ordered.indexOf(usable) + 1).find((sub) => sub.status !== 'done') : undefined;
  return {
    planId: input.planId,
    planTitle: input.planTitle,
    slug: input.slug,
    agentLabel: live?.agentDisplayName ?? '',
    state: resolveState({ hasTask: !!usable, declared, live }),
    drifted: declared !== null && declaredSub === undefined,
    currentTask,
    nextTask: nextTask ? { execTaskId: nextTask.execTaskId, title: nextTask.title } : null,
    completedCount: ordered.filter((sub) => sub.status === 'done').length,
    totalCount: ordered.length,
    blockedNote: usable && declared?.status === 'blocked' ? declared.note : null,
  };
}

function rank(conversation: PlanConversation): number {
  return { working: 4, preparing: 3, needs_attention: 2, idle: 1 }[conversation.activity] ?? 0;
}

function resolveState({ hasTask, declared, live }: { hasTask: boolean; declared: CurrentTaskDeclaration | null; live: PlanConversation | null }): PlanWorkState {
  if (!live) return hasTask ? 'stopped' : 'preparing';
  if (hasTask && declared?.status === 'blocked') return 'blocked';
  if (!hasTask) return 'preparing';
  if (live.activity === 'working' || live.activity === 'preparing') return 'working';
  return live.activity === 'needs_attention' ? 'waiting' : 'idle';
}
