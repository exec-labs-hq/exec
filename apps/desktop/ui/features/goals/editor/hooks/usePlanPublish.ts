/** Final Plan editor confirmation ownership.
 * Confirm and index.
 *
 * Confirm is deliberate and separate from autosave: it writes an immutable
 * revision, regenerates the checklist, and indexes the plan for the
 * organization. Autosave only ever touches the local working file.
 */
import { useCallback, useMemo } from "react";
import { execPublish, execReindex } from '../../api/projector.js';
import type { PlanDetail } from '../../model/contracts.js';
import type { PlanWorktreeBinding } from '../../model/runtime.js';
import { buildSnapshot } from '../model/plan-identity.js';
import type { PlanDocument } from "./usePlanDocument.js";
import type { PlanStatusSlot } from '../model/plan-status.js';
import type { ConfirmedPlanSnapshot } from '../../model/implementation.js';

export interface PlanPublish {
  confirm: () => Promise<ConfirmedPlanSnapshot | null>;
  /** Confirm the current editable plan, or reuse its immutable snapshot. */
  prepareImplementation: () => Promise<ConfirmedPlanSnapshot | null>;
  canPrepareImplementation: boolean;
  retryIndex: () => Promise<void>;
}

export function usePlanPublish({
  planId,
  organizationId,
  detail,
  binding,
  document,
  status,
  reload,
  refreshPlans,
}: {
  planId: string;
  organizationId: string | null;
  detail: PlanDetail | null;
  binding: PlanWorktreeBinding | null;
  document: PlanDocument;
  status: PlanStatusSlot;
  reload: () => Promise<void>;
  refreshPlans: () => Promise<void>;
}): PlanPublish {
  const { setPublish, reportError } = status;
  const { flush, markConfirmed } = document;

  const confirm = useCallback(async (): Promise<ConfirmedPlanSnapshot | null> => {
    if (!organizationId || !detail || !binding?.repositoryId) return null;
    // Confirm publishes what is on disk, so the draft settles first. A failed
    // flush means we do not know what we would be publishing.
    const settled = await flush();
    if (!settled) {
      setPublish({ kind: "error", message: "Couldn't save this plan before confirming." });
      return null;
    }
    setPublish({ kind: "publishing" });
    // `flush` returns the exact bytes paired with this digest. Reading React
    // state here would permit a late keystroke to publish an older digest with
    // a newer body, so the settled disk snapshot is the only publish input.
    const { documents, subPlans } = buildSnapshot(settled.body);
    try {
      const result = await execPublish(
        organizationId,
        planId,
        binding.repositoryId,
        settled.digest,
        documents,
        subPlans,
      );
      setPublish(result.indexed ? { kind: "confirmed" } : { kind: "index_pending" });
      markConfirmed();
      const snapshot = { planRevisionId: result.planRevisionId, body: settled.body };
      // The revision is already durable. A late list/detail refresh must not
      // turn that success into a second confirmation attempt.
      await Promise.all([refreshPlans(), reload()]).catch(() => undefined);
      return snapshot;
    } catch (error) {
      reportError(error, "Couldn't confirm this plan.");
      return null;
    }
  }, [
    binding, detail, flush, markConfirmed, organizationId, planId,
    refreshPlans, reload, reportError, setPublish,
  ]);

  const reusableImplementationSnapshot = useMemo((): ConfirmedPlanSnapshot | null => {
    const revisionId = detail?.plan.confirmedPlanRevisionId;
    const body = detail?.confirmedPlanBody;
    return !document.contentDrift && revisionId && body ? { planRevisionId: revisionId, body } : null;
  }, [detail, document.contentDrift]);
  const canConfirmForImplementation = !!(
    organizationId
    && binding?.repositoryId
    && detail
    && document.phase === "ready"
  );
  const canPrepareImplementation = reusableImplementationSnapshot !== null || canConfirmForImplementation;

  const prepareImplementation = useCallback(async (): Promise<ConfirmedPlanSnapshot | null> => {
    if (reusableImplementationSnapshot) return reusableImplementationSnapshot;
    if (!canConfirmForImplementation) return null;
    return confirm();
  }, [canConfirmForImplementation, confirm, reusableImplementationSnapshot]);

  const retryIndex = useCallback(async () => {
    if (!organizationId || !detail) return;
    setPublish({ kind: "publishing" });
    try {
      const result = await execReindex(organizationId, planId);
      setPublish(result.indexed ? { kind: "confirmed" } : { kind: "index_pending" });
      await refreshPlans();
    } catch {
      setPublish({ kind: "index_pending" });
    }
  }, [detail, organizationId, planId, refreshPlans, setPublish]);

  return { confirm, prepareImplementation, canPrepareImplementation, retryIndex };
}
