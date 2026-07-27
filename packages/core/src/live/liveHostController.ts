/**
 * LiveHostController — real-time utterance routing core.
 *
 * The Live Host is the layer between always-on voice capture and deep worker
 * execution. It can ask a small model-backed classifier for nuanced routing,
 * then falls back to deterministic rules for local controls, invalid JSON,
 * provider failures, or low confidence.
 */

import {
  type LiveHostConversationState,
  type LiveHostDecision,
  type LiveHostIntent,
} from './intent.js';
import {
  classifyDelegation,
  type DelegationClassification,
} from './delegationClassifier.js';
import type { TaskSupervisor, TaskSnapshot } from '../workers/taskSupervisor.js';
import type { WorkerModelRoute, WorkerRole } from '../workers/modelRouter.js';

/** Optional model-backed classifier supplied by VoxSession. */
export type LiveHostModelDecider = (
  utterance: string,
  state: LiveHostConversationState,
) => Promise<LiveHostDecision | null>;

/** Dependencies supplied by VoxSession. */
export interface LiveHostControllerOptions {
  tasks: TaskSupervisor;
  workerModel: () => string;
  workerRoute?: (role: WorkerRole) => WorkerModelRoute;
  decideWithModel?: LiveHostModelDecider;
  classifyDelegation?: (
    utterance: string,
    state: LiveHostConversationState,
  ) => DelegationClassification;
}

/** Result of routing one utterance. */
export interface LiveHostRouteResult {
  decision: LiveHostDecision;
  task?: TaskSnapshot;
}

/** Lightweight conversation router for the future live-host runtime. */
export class LiveHostController {
  constructor(private readonly opts: LiveHostControllerOptions) {}

  /** Classify and apply one user utterance to task/permission state. */
  async route(utterance: string, state: LiveHostConversationState): Promise<LiveHostRouteResult> {
    const decision = await this.decide(utterance, state);
    const task = this.applyDecision(utterance, decision);
    return { decision, task };
  }

  /** Apply a model-authored control frame after runtime validation. */
  applyModelDecision(
    utterance: string,
    decision: LiveHostDecision,
    state: LiveHostConversationState,
  ): LiveHostRouteResult {
    const normalized = this.validateModelDecision(utterance, decision, state);
    if (!normalized) {
      return { decision: { intent: 'keep_listening', confidence: 0.5, needsWorker: false } };
    }
    const routed = this.applyDelegationClassification(utterance, normalized, state);
    const task = this.applyDecision(utterance, routed);
    return { decision: routed, task };
  }

  private validateModelDecision(
    utterance: string,
    decision: LiveHostDecision,
    state: LiveHostConversationState,
  ): LiveHostDecision | null {
    const active = state.activeTaskId ?? this.opts.tasks.latestActive()?.id;
    const normalized: LiveHostDecision = {
      intent: decision.intent,
      confidence: Math.max(0, Math.min(1, decision.confidence)),
      taskId: decision.taskId,
      workerInstruction: decision.workerInstruction
        ? compactLine(decision.workerInstruction, 800)
        : undefined,
      permissionApproved: decision.permissionApproved,
      needsWorker: decision.needsWorker,
      needsQuickAction: decision.needsQuickAction,
    };

    if (normalized.intent === 'answer_permission') {
      if (!state.pendingPermission || typeof normalized.permissionApproved !== 'boolean') {
        return null;
      }
      normalized.taskId = state.pendingPermission.taskId;
      normalized.needsWorker = false;
      normalized.needsQuickAction = false;
      return normalized;
    }

    if (normalized.intent === 'modify_task') {
      normalized.taskId = validTaskId(normalized.taskId, state) ?? active;
      if (!normalized.taskId) return null;
      normalized.workerInstruction = normalized.workerInstruction ?? utterance;
      normalized.needsWorker = true;
      normalized.needsQuickAction = false;
      return normalized;
    }

    if (normalized.intent === 'cancel_task') {
      normalized.taskId = validTaskId(normalized.taskId, state) ?? active;
      if (!normalized.taskId) return null;
      normalized.needsWorker = false;
      normalized.needsQuickAction = false;
      return normalized;
    }

    if (normalized.intent === 'new_task') {
      normalized.workerInstruction = normalized.workerInstruction ?? utterance;
      normalized.needsWorker = true;
      normalized.needsQuickAction = false;
      return normalized;
    }

    if (normalized.intent === 'quick_action') {
      normalized.workerInstruction = normalized.workerInstruction ?? utterance;
      normalized.needsWorker = false;
      normalized.needsQuickAction = true;
      return normalized;
    }

    normalized.needsWorker = false;
    normalized.needsQuickAction = false;
    return normalized;
  }

  private async decide(
    utterance: string,
    state: LiveHostConversationState,
  ): Promise<LiveHostDecision> {
    const local = this.decideDeterministic(utterance, state);
    if (isFastLocalDecision(local)) return local;

    const modeled = await this.opts.decideWithModel?.(utterance, state).catch(() => null);
    const normalized = modeled ? this.normalizeDecision(utterance, modeled, state) : null;
    if (normalized && normalized.confidence >= 0.55) {
      return this.applyDelegationClassification(utterance, normalized, state);
    }
    return this.applyDelegationClassification(utterance, local, state);
  }

  private decideDeterministic(
    utterance: string,
    state: LiveHostConversationState,
  ): LiveHostDecision {
    const text = utterance.trim();
    const normalized = text.toLowerCase();
    if (!text) return decision('keep_listening', 1);

    if (state.pendingPermission && yesNo(normalized) !== null) {
      const approved = yesNo(normalized) === true;
      return {
        intent: 'answer_permission',
        confidence: 0.95,
        taskId: state.pendingPermission.taskId,
        permissionApproved: approved,
      };
    }

    if (/\b(stop talking|be quiet|quiet|silence)\b/i.test(text)) {
      return decision('stop_speaking', 0.9);
    }

    if (looksLikeCasualConversation(text)) {
      return decision('direct_answer', 0.9);
    }

    if (/\b(cancel|stop|abort|never mind|nevermind|drop it)\b/i.test(text)) {
      return {
        intent: 'cancel_task',
        confidence: 0.9,
        taskId: state.activeTaskId ?? this.opts.tasks.latestActive()?.id,
      };
    }

    const active = state.activeTaskId ?? this.opts.tasks.latestActive()?.id;
    if (active && /\b(actually|instead|only|change|make it|narrow|scope)\b/i.test(text)) {
      return {
        intent: 'modify_task',
        confidence: 0.82,
        taskId: active,
        workerInstruction: text,
        needsWorker: true,
      };
    }

    if (looksLikeQuickAction(text)) {
      return {
        intent: 'quick_action',
        confidence: 0.86,
        workerInstruction: text,
        needsWorker: false,
        needsQuickAction: true,
      };
    }

    if (looksLikeWorkRequest(text)) {
      return {
        intent: 'new_task',
        confidence: 0.86,
        workerInstruction: text,
        needsWorker: true,
      };
    }

    return {
      intent: 'direct_answer',
      confidence: isQuestion(text) ? 0.68 : 0.58,
      needsWorker: false,
    };
  }

  private normalizeDecision(
    utterance: string,
    decision: LiveHostDecision,
    state: LiveHostConversationState,
  ): LiveHostDecision | null {
    const active = state.activeTaskId ?? this.opts.tasks.latestActive()?.id;
    const normalized: LiveHostDecision = {
      ...decision,
      confidence: Math.max(0, Math.min(1, decision.confidence)),
      spoken: decision.spoken ? compactLine(decision.spoken, 160) : undefined,
      workerInstruction: decision.workerInstruction
        ? compactLine(decision.workerInstruction, 800)
        : undefined,
    };

    if (normalized.intent === 'answer_permission' && !state.pendingPermission) return null;
    if (normalized.intent === 'answer_permission') {
      normalized.taskId = state.pendingPermission?.taskId;
      normalized.needsWorker = false;
    }

    if (normalized.intent === 'modify_task') {
      normalized.taskId = validTaskId(normalized.taskId, state) ?? active;
      if (!normalized.taskId) return this.decideDeterministic(utterance, state);
      normalized.workerInstruction = normalized.workerInstruction ?? utterance;
      normalized.needsWorker = true;
    }

    if (normalized.intent === 'cancel_task') {
      normalized.taskId = validTaskId(normalized.taskId, state) ?? active;
      if (!normalized.taskId) return null;
      normalized.needsWorker = false;
    }

    if (looksLikeQuickAction(utterance) && normalized.intent === 'direct_answer') {
      return {
        intent: 'quick_action',
        confidence: Math.max(0.76, normalized.confidence),
        spoken: normalized.spoken,
        workerInstruction: utterance,
        needsWorker: false,
        needsQuickAction: true,
      };
    }

    if (normalized.intent === 'new_task') {
      if (looksLikeCasualConversation(utterance)) {
        return { intent: 'direct_answer', confidence: 0.9, needsWorker: false };
      }
      if (looksLikeQuickAction(utterance)) {
        return {
          intent: 'quick_action',
          confidence: 0.82,
          spoken: normalized.spoken,
          workerInstruction: normalized.workerInstruction ?? utterance,
          needsWorker: false,
          needsQuickAction: true,
        };
      }
      if (isQuestion(utterance) && !looksLikeWorkRequest(utterance)) {
        return {
          intent: 'direct_answer',
          confidence: 0.72,
          spoken: normalized.spoken,
          needsWorker: false,
        };
      }
      normalized.workerInstruction = normalized.workerInstruction ?? utterance;
      normalized.needsWorker = true;
    }

    if (normalized.intent === 'quick_action') {
      if (!looksLikeQuickAction(utterance)) return this.decideDeterministic(utterance, state);
      normalized.workerInstruction = normalized.workerInstruction ?? utterance;
      normalized.needsWorker = false;
      normalized.needsQuickAction = true;
    }

    if (
      normalized.intent === 'direct_answer' ||
      normalized.intent === 'quick_action' ||
      normalized.intent === 'clarify' ||
      normalized.intent === 'side_question' ||
      normalized.intent === 'keep_listening' ||
      normalized.intent === 'stop_speaking'
    ) {
      normalized.needsWorker = false;
    }

    return normalized;
  }

  private applyDecision(utterance: string, decision: LiveHostDecision): TaskSnapshot | undefined {
    switch (decision.intent) {
      case 'new_task': {
        const route = this.workerRoute('coder');
        const task = this.opts.tasks.start({
          title: titleFrom(utterance),
          instruction: decision.workerInstruction ?? utterance,
          model: route?.model.model ?? this.opts.workerModel(),
          workerRole: route?.role,
          modelAssignment: route?.model,
          toolPolicy: route?.toolPolicy,
          sourceUtterance: utterance,
        });
        return this.opts.tasks.snapshot().find((item) => item.id === task.spec.id);
      }
      case 'modify_task': {
        if (!decision.taskId) return undefined;
        this.opts.tasks.modify(
          decision.taskId,
          decision.workerInstruction ?? utterance,
          utterance,
        );
        return this.opts.tasks.snapshot().find((item) => item.id === decision.taskId);
      }
      case 'cancel_task':
        if (decision.taskId) this.opts.tasks.cancel(decision.taskId);
        return decision.taskId
          ? this.opts.tasks.snapshot().find((item) => item.id === decision.taskId)
          : undefined;
      default:
        return undefined;
    }
  }

  private workerRoute(role: WorkerRole): WorkerModelRoute | undefined {
    return this.opts.workerRoute?.(role);
  }

  private applyDelegationClassification(
    utterance: string,
    decision: LiveHostDecision,
    state: LiveHostConversationState,
  ): LiveHostDecision {
    if (!decision.needsWorker) return decision;
    if (decision.intent !== 'new_task' && decision.intent !== 'modify_task') return decision;

    const delegation = (this.opts.classifyDelegation ?? classifyDelegation)(utterance, state);
    if (delegation.mode !== 'multi_worker_candidate') {
      return { ...decision, delegation };
    }

    return {
      ...decision,
      delegation,
      spoken: decision.spoken,
    };
  }
}

function decision(intent: LiveHostIntent, confidence: number, spoken?: string): LiveHostDecision {
  return { intent, confidence, spoken };
}

function yesNo(value: string): boolean | null {
  if (/^(yes|yep|yeah|approve|approved|allow|go ahead|confirm)\b/.test(value)) return true;
  if (/^(no|nope|deny|denied|reject|cancel)\b/.test(value)) return false;
  return null;
}

function titleFrom(utterance: string): string {
  const cleaned = utterance.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 64) return cleaned;
  return `${cleaned.slice(0, 61)}...`;
}

function isFastLocalDecision(decision: LiveHostDecision): boolean {
  return (
    decision.intent === 'answer_permission' ||
    decision.intent === 'direct_answer' ||
    decision.intent === 'stop_speaking' ||
    decision.intent === 'cancel_task' ||
    decision.intent === 'keep_listening'
  );
}

function looksLikeCasualConversation(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  return (
    /^(hi|hello|hey|yo|good morning|good afternoon|good evening)\b/.test(normalized) ||
    /\b(thanks|thank you|appreciate it)\b/.test(normalized) ||
    /\b(how are you|how are you doing|how's it going|how are things)\b/.test(normalized) ||
    /\b(who are you|what are you|introduce yourself)\b/.test(normalized) ||
    /\b(who (made|created|built) you|who are you built by|who built you)\b/.test(normalized) ||
    /\b(what can you do|what do you do|help me understand exec)\b/.test(normalized)
  );
}

function isQuestion(text: string): boolean {
  return /\?$/.test(text.trim()) || /^(what|why|how|when|where|who|can you explain)\b/i.test(text);
}

function looksLikeWorkRequest(text: string): boolean {
  if (looksLikeQuickAction(text)) return false;
  if (/\b(production ready|make .+ ready|ship|harden|polish)\b/i.test(text)) return true;
  return /\b(implement|fix|create|build|change|update|refactor|rewrite|run|test|edit|delete|move|rename|install|debug|review|commit|merge|deploy|continue|proceed|start)\b/i.test(
    text,
  ) || /\b(go ahead|go for next|next step|do it|worktree|branch|diff|database|schema)\b/i.test(text);
}

function looksLikeQuickAction(text: string): boolean {
  if (/\b(implement|fix|create|build|change|update|refactor|rewrite|test|edit|delete|move|rename|install|debug|commit|merge|deploy)\b/i.test(text)) {
    return false;
  }
  if (/\b(where am i|pwd|current directory|git status|status of git|ls|tree)\b/i.test(text)) {
    return true;
  }
  if (/\b(director(?:y|ies)|folders?|files?|paths?|repo|repository|workspace|cwd|package\.json|readme|logs?)\b/i.test(text)) {
    return /\b(list|show|print|display|read|open|cat|grep|search|find|check)\b/i.test(text);
  }
  return false;
}

function validTaskId(
  taskId: string | undefined,
  state: LiveHostConversationState,
): string | undefined {
  if (!taskId) return undefined;
  return state.activeTasks.some((task) => task.id === taskId) ? taskId : undefined;
}

function compactLine(value: string, max: number): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}
