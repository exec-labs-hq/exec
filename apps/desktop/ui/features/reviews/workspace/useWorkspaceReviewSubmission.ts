import { useCallback, useEffect, useRef, useState } from 'react';

import { reviewOperationStatus, reviewStopBatch } from '../api.js';
import { reviewReasonCopy } from '../model/review-copy.js';
import type { ReviewerChoice } from '../model/reviewer-selection.js';

const POLL_INTERVAL_MS = 500;
const POLL_ATTEMPTS = 360;

export type WorkspaceReviewRefusal = 'secret_paths' | 'consent';
export interface WorkspaceReviewSubmissionIdentity {
  operationId: string;
  batchId: string;
  reviewers: Array<ReviewerChoice & { runId: string }>;
}
export interface WorkspaceReviewSubmission {
  isSubmitting: boolean;
  isPreparing: boolean;
  error: string | null;
  refusal: WorkspaceReviewRefusal | null;
  clearError: () => void;
  submit: (send: (request: WorkspaceReviewSubmissionIdentity) => Promise<unknown>) => Promise<void>;
  stop: (batchId?: string | null) => Promise<void>;
}

function isConsentRefusal(error: unknown): boolean {
  return !!error && typeof error === 'object'
    && (error as { code?: unknown }).code === 'review_consent_required';
}

/** One native review admission with a bounded post-admission observation poll. */
export function useWorkspaceReviewSubmission(
  choices: readonly ReviewerChoice[],
  onAdmitted: () => void,
): WorkspaceReviewSubmission {
  const [isSubmitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<WorkspaceReviewRefusal | null>(null);
  const [pendingOperation, setPendingOperation] = useState<string | null>(null);
  const submittedBatch = useRef<string | null>(null);
  const inFlight = useRef(false);
  useEffect(() => {
    if (!pendingOperation) return;
    let cancelled = false;
    let attempts = 0;
    const poll = window.setInterval(() => {
      attempts += 1;
      if (attempts > POLL_ATTEMPTS) { if (!cancelled) setPendingOperation(null); return; }
      void reviewOperationStatus(pendingOperation).then((status) => {
        if (cancelled || !status?.settled) return;
        setPendingOperation(null);
        if (status.phase !== 'failed') return;
        submittedBatch.current = null;
        if (status.reasonCode === 'review_secret_paths_unconfirmed') { setRefusal('secret_paths'); return; }
        setError(reviewReasonCopy(status.reasonCode));
      }).catch(() => undefined);
    }, POLL_INTERVAL_MS);
    return () => { cancelled = true; window.clearInterval(poll); };
  }, [pendingOperation]);
  const submit = useCallback(async (
    send: (request: WorkspaceReviewSubmissionIdentity) => Promise<unknown>,
  ): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setRefusal(null);
    const identity: WorkspaceReviewSubmissionIdentity = {
      operationId: `op_${crypto.randomUUID()}`,
      batchId: `batch_${crypto.randomUUID()}`,
      reviewers: choices.map((choice) => ({ ...choice, runId: `run_${crypto.randomUUID()}` })),
    };
    try {
      await send(identity);
      submittedBatch.current = identity.batchId;
      setPendingOperation(identity.operationId);
      onAdmitted();
    } catch (submitError) {
      if (isConsentRefusal(submitError)) setRefusal('consent');
      else setError(reviewReasonCopy(null));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }, [choices, onAdmitted]);
  const stop = useCallback(async (batchId?: string | null): Promise<void> => {
    const target = batchId ?? submittedBatch.current;
    if (!target) return;
    await reviewStopBatch(target).catch(() => undefined);
    onAdmitted();
  }, [onAdmitted]);
  return {
    isSubmitting,
    isPreparing: pendingOperation !== null,
    error,
    refusal,
    clearError: () => { setError(null); setRefusal(null); },
    submit,
    stop,
  };
}
