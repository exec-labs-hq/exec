/**
 * Submitting a review, and finding out whether it was admitted.
 *
 * Everything after submission belongs to the native coordinator: the sessions,
 * the ten-minute deadline, Stop, validation, and the terminal outcome. What a
 * surface owns is exactly what is here - a reviewer selection, one bounded
 * request, and the answer to "was it admitted".
 *
 * The admission poll exists because an admission that never becomes a batch
 * produces no projection to reload, so its refusal has to be asked for. It is
 * bounded and observation only: giving up changes nothing about the operation's
 * durable state.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { reviewOperationStatus, reviewStopBatch } from "../../shared/ipc.js";
import { reviewReasonCopy } from "./review-copy.js";
import type { ReviewerChoice } from "./reviewer-selection.js";

/**
 * Three minutes at half-second intervals.
 *
 * The bound has to outlast preparation, not just the call: capturing a tree and
 * exporting it once per reviewer takes seconds to tens of seconds, and a poll
 * that gave up first would leave a refusal nobody ever saw.
 */
const POLL_INTERVAL_MS = 500;
const POLL_ATTEMPTS = 360;

/** A refusal the surface can answer, rather than only report. */
export type ReviewRefusal = "secret_paths" | "consent";

export interface ReviewSubmission {
  /** True only while the request itself is in flight, never while reviewing. */
  isSubmitting: boolean;
  /**
   * True from the moment a submission is accepted until native answers its
   * admission.
   *
   * Capture and export happen in that window, and no batch exists yet to
   * project, so this is what keeps the primary action disabled. Without it a
   * second press during preparation would admit a second batch and charge every
   * provider twice.
   */
  isPreparing: boolean;
  /** The refusal a person needs to see, already in product language. */
  error: string | null;
  /**
   * A refusal with an answer, rather than a sentence.
   *
   * Native decides both: consent is checked before anything is captured, and
   * the secret-shaped path check runs against the captured range, which
   * includes committed branch work the renderer's preview cannot see. The
   * surface responds by asking the person and submitting again.
   */
  refusal: ReviewRefusal | null;
  clearError: () => void;
  submit: (send: (request: SubmissionIdentity) => Promise<unknown>) => Promise<void>;
  /**
   * Stop one running submission.
   *
   * The caller passes the batch durable state says is running, because a review
   * outlives the surface that started it: after a reload, or a move to another
   * tab and back, this hook has never submitted anything and would otherwise
   * have nothing to stop while the person is looking at a Stop button.
   */
  stop: (batchId?: string | null) => Promise<void>;
  /** The batch this surface submitted, if any is still worth stopping. */
  submittedBatchId: string | null;
}

/** Identifiers allocated before the call, so a retry replays one admission. */
export interface SubmissionIdentity {
  operationId: string;
  batchId: string;
  reviewers: Array<ReviewerChoice & { runId: string }>;
}

/** Native refuses an unapproved provider synchronously, with this code. */
function isConsentRefusal(error: unknown): boolean {
  return !!error
    && typeof error === "object"
    && (error as { code?: unknown }).code === "review_consent_required";
}

export function useReviewSubmission(
  choices: readonly ReviewerChoice[],
  onAdmitted: () => void,
): ReviewSubmission {
  const [isSubmitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<ReviewRefusal | null>(null);
  const [pendingOperation, setPendingOperation] = useState<string | null>(null);
  const submittedBatch = useRef<string | null>(null);
  // Guards a double submit from a fast second click, before React has re-run.
  const inFlight = useRef(false);

  useEffect(() => {
    if (!pendingOperation) return;
    let cancelled = false;
    let attempts = 0;
    const poll = window.setInterval(() => {
      attempts += 1;
      if (attempts > POLL_ATTEMPTS) {
        if (!cancelled) setPendingOperation(null);
        return;
      }
      void reviewOperationStatus(pendingOperation)
        .then((status) => {
          if (cancelled || !status?.settled) return;
          setPendingOperation(null);
          if (status.phase === "failed") {
            submittedBatch.current = null;
            if (status.reasonCode === "review_secret_paths_unconfirmed") {
              // Not an error: the person has something to decide. Answering it
              // resubmits, and the acknowledgement covers only that submission.
              setRefusal("secret_paths");
              return;
            }
            setError(reviewReasonCopy(status.reasonCode));
          }
        })
        .catch(() => undefined);
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(poll);
    };
  }, [pendingOperation]);

  const submit = useCallback(async (
    send: (request: SubmissionIdentity) => Promise<unknown>,
  ): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    setRefusal(null);
    // Allocated before the call so a retry after a lost response replays the
    // same admission instead of charging every provider a second time.
    const identity: SubmissionIdentity = {
      operationId: `op_${crypto.randomUUID()}`,
      batchId: `batch_${crypto.randomUUID()}`,
      reviewers: choices.map((choice) => ({ ...choice, runId: `run_${crypto.randomUUID()}` })),
    };
    try {
      await send(identity);
      submittedBatch.current = identity.batchId;
      setPendingOperation(identity.operationId);
      onAdmitted();
    } catch (error) {
      // Admission refused before anything durable existed. Consent is the one
      // refusal here a person can answer; everything else is a condition they
      // cannot act on beyond trying again.
      if (isConsentRefusal(error)) setRefusal("consent");
      else setError(reviewReasonCopy(null));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }, [choices, onAdmitted]);

  const stop = useCallback(async (batchId?: string | null): Promise<void> => {
    // The submitted id is the fallback rather than the answer: it covers the
    // moment between admission and the projection catching up, when durable
    // state does not yet name a running batch.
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
    clearError: () => {
      setError(null);
      setRefusal(null);
    },
    submit,
    stop,
    submittedBatchId: submittedBatch.current,
  };
}
