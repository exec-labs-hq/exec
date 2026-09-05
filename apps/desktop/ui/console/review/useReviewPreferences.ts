/**
 * Remembering a person's reviewer choices between sessions.
 *
 * This is convenience state and nothing more. A submitted batch records its own
 * ordered reviewers durably, so attribution is never read from here: losing this
 * preference costs one re-selection, and trusting it for attribution would let a
 * later local edit rewrite who reviewed what.
 *
 * Provider consent is deliberately not here. An approval to send someone's
 * source to a provider is a gate on admission, so it lives in native and this
 * hook only projects it.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { reviewConsentedProviders, reviewGrantProviderConsent } from "../../shared/ipc.js";
import {
  MAX_REVIEWERS,
  type ReviewDestination,
  type ReviewerChoice,
} from "./reviewer-selection.js";

const NAMESPACE = "exec.reviewers.v1";

function key(userId: string, destination: ReviewDestination): string {
  return `${NAMESPACE}:${userId}:${destination}`;
}

/** Values hold bounded harness and model identifiers only. */
function readChoices(storageKey: string): ReviewerChoice[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is ReviewerChoice =>
        !!entry
        && typeof entry === "object"
        && typeof (entry as ReviewerChoice).harnessId === "string"
        && typeof (entry as ReviewerChoice).modelId === "string"
        && (entry as ReviewerChoice).harnessId.length <= 128
        && (entry as ReviewerChoice).modelId.length <= 256)
      .slice(0, MAX_REVIEWERS)
      .map((entry) => ({ harnessId: entry.harnessId, modelId: entry.modelId }));
  } catch {
    // A corrupt or unavailable store is not an error a person can act on. They
    // simply pick their reviewers again.
    return [];
  }
}

export interface ReviewPreferences {
  /** The last valid selection, or an empty list on a first run. */
  saved: ReviewerChoice[];
  remember: (choices: readonly ReviewerChoice[]) => void;
  /**
   * Whether this harness has been approved for workspace source disclosure.
   *
   * A projection of native state. Native refuses admission on the same fact, so
   * a stale `true` here costs one refusal rather than an unapproved disclosure.
   */
  hasConsent: (harnessId: string) => boolean;
  /** Record an approval durably, then reflect it. */
  grantConsent: (harnessId: string) => Promise<void>;
}

/**
 * Scoped per authenticated user and per destination.
 *
 * Two people sharing a machine must not inherit each other's reviewers, and a
 * plan reviewer is a different decision from a workspace reviewer: one reads a
 * confirmed plan, the other reads a person's uncommitted source.
 */
export function useReviewPreferences(
  userId: string | undefined,
  destination: ReviewDestination,
): ReviewPreferences {
  const storageKey = userId ? key(userId, destination) : null;
  // Read once per key. Later writes come from this surface, so re-reading on
  // every render would only risk showing a stale value mid-edit.
  const saved = useMemo(
    () => (storageKey ? readChoices(storageKey) : []),
    [storageKey],
  );

  const remember = useCallback((choices: readonly ReviewerChoice[]): void => {
    if (!storageKey) return;
    try {
      window.localStorage.setItem(
        storageKey,
        JSON.stringify(choices.slice(0, MAX_REVIEWERS).map((choice) => ({
          harnessId: choice.harnessId,
          modelId: choice.modelId,
        }))),
      );
    } catch {
      // Persistence is a convenience; the current selection still works.
    }
  }, [storageKey]);

  const [consented, setConsented] = useState<readonly string[]>([]);

  // Only the workspace destination discloses source to a provider. Plan review
  // reads an artifact the person already confirmed, so it asks for nothing.
  const needsConsent = destination === "workspace" && !!userId;
  useEffect(() => {
    if (!needsConsent) {
      setConsented([]);
      return;
    }
    let cancelled = false;
    void reviewConsentedProviders()
      .then((approved) => { if (!cancelled) setConsented(approved); })
      .catch(() => { if (!cancelled) setConsented([]); });
    return () => { cancelled = true; };
  }, [needsConsent, userId]);

  const hasConsent = useCallback(
    (harnessId: string): boolean => consented.includes(harnessId),
    [consented],
  );

  const grantConsent = useCallback(async (harnessId: string): Promise<void> => {
    // Durable first. Reflecting an approval that was not recorded would send a
    // person into a refusal they cannot explain.
    await reviewGrantProviderConsent(harnessId);
    setConsented((current) =>
      current.includes(harnessId) ? current : [...current, harnessId]);
  }, []);

  return { saved, remember, hasConsent, grantConsent };
}
