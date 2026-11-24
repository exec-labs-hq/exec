import { organizationMutationGet } from '../features/organizations/api.js';

/** How long to keep polling an uncertain provider outcome before giving up. */
const RECONCILE_POLL_INTERVAL_MS = 1_500;
const RECONCILE_MAX_ATTEMPTS = 20;

export type ReconcileOutcome =
  | { kind: 'succeeded'; organizationId: string }
  | { kind: 'failed' }
  | { kind: 'aborted' };

/**
 * Poll one reconciling organization create operation to a terminal state without
 * ever resubmitting it.
 */
export async function pollOrganizationReconciliation(
  operationId: string,
  isActive: () => boolean,
): Promise<ReconcileOutcome> {
  for (let attempt = 0; attempt < RECONCILE_MAX_ATTEMPTS; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, RECONCILE_POLL_INTERVAL_MS));
    if (!isActive()) return { kind: 'aborted' };
    try {
      const result = await organizationMutationGet(operationId);
      if (!isActive()) return { kind: 'aborted' };
      if (result.operation.status === 'succeeded' && result.organization) {
        return { kind: 'succeeded', organizationId: result.organization.id };
      }
      if (result.operation.status === 'failed') return { kind: 'failed' };
    } catch {
      // A transient read failure is not an outcome. Keep polling within bounds.
    }
  }
  return isActive() ? { kind: 'failed' } : { kind: 'aborted' };
}
