import { useCallback, useEffect, useMemo, useState } from 'react';

import { reviewConsentedProviders, reviewGrantProviderConsent } from '../api.js';
import { MAX_REVIEWERS, type ReviewDestination, type ReviewerChoice } from '../model/reviewer-selection.js';
import type { ReviewPreferences } from '../model/workspace-review.js';

const NAMESPACE = 'exec.reviewers.v1';

function readChoices(storageKey: string): ReviewerChoice[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is ReviewerChoice => !!entry && typeof entry === 'object'
      && typeof (entry as ReviewerChoice).harnessId === 'string'
      && typeof (entry as ReviewerChoice).modelId === 'string'
      && (entry as ReviewerChoice).harnessId.length <= 128
      && (entry as ReviewerChoice).modelId.length <= 256).slice(0, MAX_REVIEWERS)
      .map((entry) => ({ harnessId: entry.harnessId, modelId: entry.modelId }));
  } catch {
    return [];
  }
}

/** Keeps bounded reviewer preferences separate from durable native consent. */
export function useWorkspaceReviewPreferences(
  userId: string | undefined,
  destination: ReviewDestination,
): ReviewPreferences {
  const storageKey = userId ? `${NAMESPACE}:${userId}:${destination}` : null;
  const saved = useMemo(() => (storageKey ? readChoices(storageKey) : []), [storageKey]);
  const remember = useCallback((choices: readonly ReviewerChoice[]): void => {
    if (!storageKey) return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(choices.slice(0, MAX_REVIEWERS)
        .map((choice) => ({ harnessId: choice.harnessId, modelId: choice.modelId }))));
    } catch {
      // Convenience persistence must not prevent a current review.
    }
  }, [storageKey]);
  const [consented, setConsented] = useState<readonly string[]>([]);
  const needsConsent = destination === 'workspace' && !!userId;
  useEffect(() => {
    if (!needsConsent) { setConsented([]); return; }
    let cancelled = false;
    void reviewConsentedProviders().then((approved) => { if (!cancelled) setConsented(approved); })
      .catch(() => { if (!cancelled) setConsented([]); });
    return () => { cancelled = true; };
  }, [needsConsent, userId]);
  const hasConsent = useCallback((harnessId: string): boolean => consented.includes(harnessId), [consented]);
  const grantConsent = useCallback(async (harnessId: string): Promise<void> => {
    await reviewGrantProviderConsent(harnessId);
    setConsented((current) => current.includes(harnessId) ? current : [...current, harnessId]);
  }, []);
  return { saved, remember, hasConsent, grantConsent };
}
