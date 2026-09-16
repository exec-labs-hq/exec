import { useCallback, useMemo, useRef, useState } from 'react';

import type { WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';
import { getHarnessModels } from '../../../platform/tauri/harness/catalog.js';
import { reviewSecretShapedPaths, reviewStartWorkspaceBatch } from '../api.js';
import { groupWorkspaceReviewFindings } from '../model/workspace-review-findings.js';
import type { WorkspaceReview } from '../model/workspace-review.js';
import { useWorkspaceReviewData } from './useWorkspaceReviewData.js';
import { useWorkspaceReviewHarnessCatalog } from './useWorkspaceReviewHarnessCatalog.js';
import { useWorkspaceReviewPreferences } from './useWorkspaceReviewPreferences.js';
import { useWorkspaceReviewSelection } from './useWorkspaceReviewSelection.js';

/**
 * Saved-worktree review projection and admission state.
 *
 * Native remains the owner of review lifetime. This hook only loads durable
 * projections, emits a bounded admission request, and discards stale results.
 */
export function useWorkspaceReview({
  threadId,
  userId,
  enabled,
}: {
  threadId: string | null;
  userId: string | undefined;
  enabled: boolean;
}): WorkspaceReview {
  const preferences = useWorkspaceReviewPreferences(userId, 'workspace');
  const loadModels = useMemo(
    () => (threadId ? (harnessId: string) => getHarnessModels(threadId, harnessId) : null),
    [threadId],
  );
  const catalog = useWorkspaceReviewHarnessCatalog(loadModels);
  const { batches, commentsByBatch, currentTreeOid, refresh } = useWorkspaceReviewData({ enabled, threadId });
  const selection = useWorkspaceReviewSelection({ catalog, preferences, refresh, threadId });
  const [secretShapedPaths, setSecretShapedPaths] = useState<string[]>([]);
  const askedFor = useRef<string | null>(null);
  const flagSecretShapedPaths = useCallback((paths: readonly string[]): void => {
    const key = paths.join('\n');
    if (askedFor.current === key) return;
    askedFor.current = key;
    void reviewSecretShapedPaths(paths).then(setSecretShapedPaths).catch(() => setSecretShapedPaths([]));
  }, []);
  const latest = batches[0] ?? null;
  const runningBatchId = latest?.state === 'running' ? latest.id : null;
  const current = useMemo(() => batches.find((batch) =>
    batch.state === 'completed' && !!currentTreeOid && batch.treeOid === currentTreeOid) ?? null,
  [batches, currentTreeOid]);
  const displayed = current ?? latest;
  const comments = useMemo(() => displayed ? commentsByBatch[displayed.id] ?? [] : [], [commentsByBatch, displayed]);
  const currentComments = useMemo(() => current ? commentsByBatch[current.id] ?? [] : [], [commentsByBatch, current]);
  const findings = useMemo(() => groupWorkspaceReviewFindings(comments), [comments]);
  const currentFindings = useMemo(() => groupWorkspaceReviewFindings(currentComments), [currentComments]);
  const runCommentCounts = useMemo(() => Object.values(commentsByBatch).flat().reduce<Record<string, number>>(
    (totals, comment) => {
      totals[comment.runId] = (totals[comment.runId] ?? 0) + 1;
      return totals;
    },
    {},
  ), [commentsByBatch]);
  const countsByPath = useMemo(() => currentFindings.reduce<Record<string, number>>((totals, finding) => {
    if (!finding.path) return totals;
    totals[finding.path] = (totals[finding.path] ?? 0) + 1;
    return totals;
  }, {}), [currentFindings]);
  const submit = useCallback((options?: { secretsAcknowledged?: boolean }): void => {
    if (!threadId || !selection.isValid) return;
    void selection.submission.submit((identity) => reviewStartWorkspaceBatch({
      operationId: identity.operationId,
      batchId: identity.batchId,
      threadId,
      reviewers: identity.reviewers,
      secretsAcknowledged: options?.secretsAcknowledged ?? false,
    }));
  }, [selection.isValid, selection.submission, threadId]);
  return {
    batches,
    latest,
    comments,
    findings,
    displayed,
    runCommentCounts,
    current,
    countsByPath,
    currentCommentCount: currentFindings.length,
    isReviewing: runningBatchId !== null,
    choices: selection.choices,
    setChoice: selection.setChoice,
    addChoice: selection.addChoice,
    removeChoice: selection.removeChoice,
    agents: selection.agents,
    modelsFor: selection.modelsFor,
    isValid: selection.isValid,
    isSubmitting: selection.submission.isSubmitting,
    isPreparing: selection.submission.isPreparing,
    error: selection.submission.error,
    refusal: selection.submission.refusal,
    clearRefusal: selection.submission.clearError,
    submit,
    stop: () => void selection.submission.stop(runningBatchId),
    secretShapedPaths,
    flagSecretShapedPaths,
    preferences: selection.preferences,
  };
}
