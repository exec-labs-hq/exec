/**
 * Plans, as conditions.
 *
 * The second producer, and the one that proves the shape. A plan's truth lives
 * in the organization's index, not on this computer, so nothing can write a
 * notification the moment it becomes true - it becomes true elsewhere. Instead
 * the window that reads the index states what is open every time it reads it,
 * and anything no longer open is closed. A plan a teammate unblocks therefore
 * stops asking here without anybody clicking anything.
 *
 * This file knows about plans and nothing about notifications beyond the shape
 * of a condition: no delivery, no reading, no counting, no routing.
 */
import type { OpenCondition } from '../../shared/ipc.js';
import type { RemotePlan } from '../../shared/plan-types.js';

/** The producer id. Must match the kinds' prefix, which the native registry
 *  enforces. */
export const PLANS_SOURCE = 'plans';

/**
 * Every plan condition open right now.
 *
 * Only call this with an index that actually loaded. An empty array means
 * "nothing is open", which closes rows; producing one from a failed request
 * would clear a workspace's plan alerts on a network blip.
 */
export function planConditions(plans: RemotePlan[]): OpenCondition[] {
  const conditions: OpenCondition[] = [];
  for (const plan of plans) {
    if (plan.status === 'blocked') {
      conditions.push(condition(plan, 'plans.blocked'));
      continue;
    }
    // A plan in review is waiting on a person, which is a different sentence
    // from blocked and a different thing to do about it.
    if (plan.status === 'review') {
      conditions.push(condition(plan, 'plans.review_waiting'));
    }
  }
  return conditions;
}

function condition(plan: RemotePlan, kind: string): OpenCondition {
  return {
    kind,
    subjectKind: 'plan',
    subjectId: plan.id,
    // Every alert about one plan collapses to one line.
    groupKey: `plan:${plan.id}`,
    projectId: null,
    reasonCode: null,
    // The plan's own title, so a banner and a row can name it without joining
    // back to an index the inbox does not own. Ids and names only.
    params: { label: plan.title, planId: plan.id },
    // When the index last said it changed, not when this computer read it: the
    // list is ordered by when things happened.
    occurredAtMs: Date.parse(plan.updatedAt) || Date.now(),
  };
}
