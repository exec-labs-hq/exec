/** Final Plan editor implementation-run ownership. */
import { useCallback, useRef, useState } from "react";
import type { RemotePlan } from '../../model/contracts.js';
import { errorMessage } from '../model/plan-status.js';
import type { ConfirmedPlanSnapshot, PlanImplementationRequest } from '../../model/implementation.js';

export interface PlanRun {
  open: boolean;
  isSubmitting: boolean;
  error: string | null;
  hasAgentSelection: boolean;
  canRun: boolean;
  runUnavailableReason: string | null;
  show: () => void;
  close: () => void;
  configureAgent: () => void;
  submit: () => void;
}

/**
 * Coordinates the single Run action without letting the page component own
 * another asynchronous state machine. Starting an implementation closes the
 * form before the shared operation progress modal appears, then safely
 * reopens it only when admission fails.
 *
 * Run is implementation-only. AI review has one home in the plan rail and one
 * native lifecycle owner, so it never travels through this hook.
 */
export function usePlanRun({
  plan,
  isOwner,
  isPlanBusy,
  hasOpenComments,
  harnessId,
  modelId,
  onConfigureAgent,
  onOpenCommentsBlocked,
  canPrepareImplementation,
  onPrepareImplementation,
  onBeforeImplementation,
  onStartImplementation,
}: {
  plan: RemotePlan | null;
  isOwner: boolean;
  isPlanBusy: boolean;
  hasOpenComments: boolean;
  harnessId: string;
  modelId: string;
  onConfigureAgent: () => void;
  onOpenCommentsBlocked: () => void;
  canPrepareImplementation: boolean;
  onPrepareImplementation: () => Promise<ConfirmedPlanSnapshot | null>;
  /** Settle the mounted plan surface before direct workspace navigation. */
  onBeforeImplementation: () => Promise<boolean>;
  onStartImplementation: (request: PlanImplementationRequest) => Promise<void>;
}): PlanRun {
  const [open, setOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const hasAgentSelection = !!harnessId && !!modelId;
  const runUnavailableReason = !isOwner
    ? "Only the plan owner can run this plan."
    : isPlanBusy || isSubmitting
      ? "A plan action is already in progress."
      : null;
  const canRun = runUnavailableReason === null;

  const show = useCallback(() => {
    if (!canRun) return;
    if (hasOpenComments) {
      onOpenCommentsBlocked();
      return;
    }
    setError(null);
    setOpen(true);
  }, [canRun, hasOpenComments, onOpenCommentsBlocked]);

  const close = useCallback(() => {
    if (!isSubmitting) setOpen(false);
  }, [isSubmitting]);

  const configureAgent = useCallback(() => {
    setOpen(false);
    setError(null);
    onConfigureAgent();
  }, [onConfigureAgent]);

  const submit = useCallback(() => {
    if (!plan || !canRun || !canPrepareImplementation || !hasAgentSelection || submittingRef.current) return;
    if (hasOpenComments) {
      onOpenCommentsBlocked();
      return;
    }
    submittingRef.current = true;
    setIsSubmitting(true);
    setOpen(false);
    setError(null);

    const operation = (async () => {
      if (!(await onBeforeImplementation())) {
        throw new Error("Save this plan before starting implementation.");
      }
      const confirmed = await onPrepareImplementation();
      if (!confirmed) throw new Error("Couldn't confirm this plan before implementation.");
      const request: PlanImplementationRequest = {
        plan,
        confirmedPlanBody: confirmed.body,
        confirmedPlanRevisionId: confirmed.planRevisionId,
        harnessId,
        modelId,
      };
      await onStartImplementation(request);
    })();
    void operation
      .catch((reason: unknown) => {
        if (reason instanceof Error && reason.name === "cancelled") return;
        setError(errorMessage(
          reason,
          "Couldn't start implementation for this plan. Try again when the plan is ready.",
        ));
        setOpen(true);
      })
      .finally(() => {
        submittingRef.current = false;
        setIsSubmitting(false);
      });
  }, [canPrepareImplementation, canRun, harnessId, hasAgentSelection, hasOpenComments, modelId, onBeforeImplementation, onOpenCommentsBlocked, onPrepareImplementation, onStartImplementation, plan]);

  return {
    open,
    isSubmitting,
    error,
    hasAgentSelection,
    canRun,
    runUnavailableReason,
    show,
    close,
    configureAgent,
    submit,
  };
}
