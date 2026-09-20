/** Final Plan editor status ownership.
 * The plan surface's single status slot.
 *
 * One message shows at a time, so one owner holds it. Publishing and drafting
 * are separate lifecycles and therefore separate types - folding them into one
 * union is how the old header grew six states that could all be true at once.
 */
import { useCallback, useState } from "react";
import { errorMessage as globalErrorMessage } from "../../../../platform/tauri/operations.js";

/** Confirm and index. Deliberate, explicit, and rare. */
export type PublishState =
  | { kind: "idle" }
  | { kind: "publishing" }
  | { kind: "confirmed" }
  | { kind: "index_pending" }
  | { kind: "error"; message: string };

/** Local draft persistence. Continuous and invisible when it works. */
export type DraftState =
  | { kind: "clean" }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "conflict"; message: string };

export interface PlanStatusSlot {
  publish: PublishState;
  setPublish: (next: PublishState) => void;
  /** Report a failure using reviewed UI copy. */
  reportError: (error: unknown, fallback: string) => void;
}

/** Apply the shared error-copy boundary to the plan surface. */
export function errorMessage(error: unknown, fallback: string): string {
  return globalErrorMessage(error, fallback);
}

export function usePlanStatus(): PlanStatusSlot {
  const [publish, setPublish] = useState<PublishState>({ kind: "idle" });
  const reportError = useCallback((error: unknown, fallback: string) => {
    setPublish({ kind: "error", message: errorMessage(error, fallback) });
  }, []);
  return { publish, setPublish, reportError };
}
