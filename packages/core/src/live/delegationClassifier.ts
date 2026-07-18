/**
 * DelegationClassifier — fast simple-vs-complex task routing hints.
 *
 * This classifier runs before expensive worker planning. It is deliberately
 * deterministic and cheap: simple tasks keep the single-worker path, while broad
 * tasks get structural hints so the model-authored Live Host can explain any
 * delegation latency.
 */

import type { LiveHostConversationState } from './intent.js';

export type DelegationMode = 'single_worker' | 'multi_worker_candidate';

export interface DelegationClassification {
  mode: DelegationMode;
  confidence: number;
  /** Human-readable factors for traces/tests, not user-facing UI copy. */
  reasons: string[];
  /** True when future worker-pool planning may spend a short planning budget. */
  planningRecommended: boolean;
  /** Upper bound this classifier itself is expected to spend. */
  classifierBudgetMs: number;
  /** Future model-backed delegation planner budget, not used for simple tasks. */
  plannerBudgetMs: number;
}

const COMPLEXITY_PATTERNS: Array<[RegExp, string]> = [
  [/\b(re-?architect|architecture|redesign|refactor|rewrite)\b/i, 'architecture_change'],
  [/\b(end to end|entire|complete|everything|all of the above|whole project)\b/i, 'broad_scope'],
  [/\b(parallel|concurrent|multiple workers|multi-?worker|orchestrat)\b/i, 'orchestration'],
  [/\b(memory|worktree|merge|conflict|protocol|scheduler|worker|ui)\b/i, 'cross_layer'],
  [/\b(prod|production|hardening|scalable|ready)\b/i, 'production_hardening'],
  [/\b(step by step|one by one|in one go|all next steps)\b/i, 'multi_step'],
];

/** Classify whether a task should stay single-worker or be considered broad. */
export function classifyDelegation(
  utterance: string,
  state: LiveHostConversationState,
): DelegationClassification {
  const text = utterance.replace(/\s+/g, ' ').trim();
  const words = text.split(/\s+/).filter(Boolean);
  const reasons: string[] = [];

  for (const [pattern, reason] of COMPLEXITY_PATTERNS) {
    if (pattern.test(text) && !reasons.includes(reason)) reasons.push(reason);
  }

  if (words.length >= 24) reasons.push('long_request');
  if (countConjunctions(text) >= 2) reasons.push('many_clauses');
  if (state.activeTasks.length >= 2) reasons.push('multiple_active_tasks');

  const score = Math.min(1, reasons.length / 4);
  const complex = reasons.length >= 2 || reasons.includes('broad_scope');
  if (!complex) {
    return {
      mode: 'single_worker',
      confidence: 1 - Math.min(score, 0.45),
      reasons,
      planningRecommended: false,
      classifierBudgetMs: 50,
      plannerBudgetMs: 0,
    };
  }

  return {
    mode: 'multi_worker_candidate',
    confidence: Math.max(0.65, score),
    reasons,
    planningRecommended: true,
    classifierBudgetMs: 50,
    plannerBudgetMs: 900,
  };
}

function countConjunctions(text: string): number {
  return (text.match(/\b(and|also|then|plus|with)\b/gi) ?? []).length;
}
