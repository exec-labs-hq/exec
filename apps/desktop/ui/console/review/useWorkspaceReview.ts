/**
 * The workspace panel's review state.
 *
 * Three questions, answered from durable sources rather than remembered here:
 * what reviews exist for this worktree, what they said, and whether the newest
 * one still describes what is saved on disk.
 *
 * That last question is why `currentTreeOid` is refetched rather than cached
 * across edits. Staleness is exactly "these two tree objects differ", and a
 * remembered answer would keep calling a review current after the code it
 * described had already moved.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getHarnessModels,
  onReviewChanged,
  reviewCurrentTree,
  reviewListWorkspaceBatches,
  reviewSecretShapedPaths,
  reviewStartWorkspaceBatch,
  reviewWorkspaceComments,
  type WorkspaceReviewBatch,
  type WorkspaceReviewComment,
} from "../../shared/ipc.js";
import { useHarnessCatalog } from "./useHarnessCatalog.js";
import { useReviewPreferences, type ReviewPreferences } from "./useReviewPreferences.js";
import { useReviewSubmission } from "./useReviewSubmission.js";
import {
  MAX_REVIEWERS,
  canSubmit,
  reconcileChoices,
  suggestNextChoice,
  type ReviewerChoice,
} from "./reviewer-selection.js";
import {
  groupWorkspaceReviewFindings,
  type WorkspaceReviewFindingGroup,
} from "./workspace-review-finding-groups.js";

export interface WorkspaceReview {
  batches: WorkspaceReviewBatch[];
  /** The newest batch, running or not. Null before the first review. */
  latest: WorkspaceReviewBatch | null;
  /**
   * Comments of the batch on display, severity-ordered by the store.
   *
   * That is the newest batch whose findings a person can act on: the completed
   * review of the tree that is saved right now when there is one, and the
   * newest batch otherwise. Starting a new review therefore does not hide the
   * results of the last one while it runs.
   */
  comments: WorkspaceReviewComment[];
  /** Conservative presentation groups for the displayed batch. */
  findings: WorkspaceReviewFindingGroup[];
  /** The batch `comments` belongs to. */
  displayed: WorkspaceReviewBatch | null;
  /** Comment counts per run id, across every batch loaded. */
  runCommentCounts: Record<string, number>;
  /**
   * The newest completed batch that still describes what is saved.
   *
   * Only this batch contributes counts to the Changes tab and the file rows: a
   * badge for an earlier version of the code would point at lines that have
   * since moved.
   */
  current: WorkspaceReviewBatch | null;
  /** Comment counts per changed path, for the current batch only. */
  countsByPath: Record<string, number>;
  /** Total distinct displayed findings in the current batch, for Changes. */
  currentCommentCount: number;
  isReviewing: boolean;
  choices: ReviewerChoice[];
  setChoice: (index: number, next: ReviewerChoice) => void;
  addChoice: () => void;
  removeChoice: (index: number) => void;
  agents: ReturnType<typeof useHarnessCatalog>["agents"];
  modelsFor: ReturnType<typeof useHarnessCatalog>["modelsFor"];
  isValid: boolean;
  isSubmitting: boolean;
  /** True while native is capturing and exporting, before any batch exists. */
  isPreparing: boolean;
  error: string | null;
  /** A refusal the surface answers by asking the person, then submitting again. */
  refusal: ReturnType<typeof useReviewSubmission>["refusal"];
  clearRefusal: () => void;
  submit: (options?: { secretsAcknowledged?: boolean }) => void;
  stop: () => void;
  /** Paths in the saved change set that look like credentials, per native. */
  secretShapedPaths: string[];
  /** Ask native which of these paths look like credentials. */
  flagSecretShapedPaths: (paths: readonly string[]) => void;
  preferences: ReviewPreferences;
}

export function useWorkspaceReview({
  threadId,
  userId,
  enabled,
}: {
  threadId: string | null;
  userId: string | undefined;
  /** False when there is no reviewable worktree, so nothing is fetched. */
  enabled: boolean;
}): WorkspaceReview {
  const preferences = useReviewPreferences(userId, "workspace");
  const loadModels = useMemo(
    () => (threadId ? (harnessId: string) => getHarnessModels(threadId, harnessId) : null),
    [threadId],
  );
  const catalog = useHarnessCatalog(loadModels);
  const [batches, setBatches] = useState<WorkspaceReviewBatch[]>([]);
  /** Keyed by batch id: the newest batch, and the current one when they differ. */
  const [commentsByBatch, setCommentsByBatch] =
    useState<Record<string, WorkspaceReviewComment[]>>({});
  const [currentTreeOid, setCurrentTreeOid] = useState<string | null>(null);
  const [secretShapedPaths, setSecretShapedPaths] = useState<string[]>([]);
  const [choices, setChoices] = useState<ReviewerChoice[]>([]);
  const [restoredFor, setRestoredFor] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const refresh = useCallback(() => setRefreshToken((token) => token + 1), []);

  useEffect(() => {
    if (!enabled || !threadId) {
      setBatches([]);
      setCommentsByBatch({});
      setCurrentTreeOid(null);
      return;
    }
    let cancelled = false;
    void reviewListWorkspaceBatches(threadId)
      .catch(() => [] as WorkspaceReviewBatch[])
      .then(async (loaded) => {
        if (cancelled) return;
        setBatches(loaded);
        // Recomputing the current tree stages the whole worktree into a
        // temporary index, so it is asked for only when there is a reviewed
        // tree to compare it against. A worktree that has never been reviewed
        // has nothing that could be stale and nothing to badge.
        const tree = loaded.length > 0
          ? await reviewCurrentTree(threadId).catch(() => null)
          : null;
        if (cancelled) return;
        setCurrentTreeOid(tree);
        // The newest batch, because its runs drive progress, and the completed
        // batch describing the tree saved right now, because that is the one
        // whose findings a person can act on. They are usually the same batch;
        // while a new review runs they are not, and loading only the newest
        // would blank the results of the last one for the duration.
        const wanted = [
          loaded[0]?.id,
          loaded.find((batch) => batch.state === "completed" && !!tree && batch.treeOid === tree)?.id,
        ].filter((id): id is string => !!id);
        const fetched = await Promise.all(
          [...new Set(wanted)].map(async (id) =>
            [id, await reviewWorkspaceComments(id).catch(() => [])] as const),
        );
        if (cancelled) return;
        setCommentsByBatch(Object.fromEntries(fetched));
      });
    return () => { cancelled = true; };
  }, [enabled, threadId, refreshToken]);

  // Native owns every review's lifetime; this surface only notices that durable
  // state moved.
  useEffect(() => {
    if (!enabled || !threadId) return;
    let cancelled = false;
    const unlisten = onReviewChanged((change) => {
      if (cancelled || change.scope !== "workspace" || change.scopeId !== threadId) return;
      refresh();
    });
    return () => {
      cancelled = true;
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, [enabled, refresh, threadId]);

  useEffect(() => {
    if (!threadId || catalog.agents.length === 0 || restoredFor === threadId) return;
    setRestoredFor(threadId);
    setChoices(reconcileChoices(preferences.saved, catalog.agents, catalog.modelsFor));
  }, [catalog.agents, catalog.modelsFor, preferences.saved, restoredFor, threadId]);

  useEffect(() => {
    for (const choice of choices) catalog.ensureModels(choice.harnessId);
  }, [catalog, choices]);

  useEffect(() => {
    setChoices((current) => {
      let changed = false;
      const next = current.map((choice) => {
        if (choice.modelId || !choice.harnessId) return choice;
        const models = catalog.modelsFor(choice.harnessId);
        if (models.length === 0) return choice;
        const preferred = models.find((model) => model.isDefault) ?? models[0]!;
        changed = true;
        return { ...choice, modelId: preferred.id };
      });
      return changed ? next : current;
    });
  }, [catalog]);

  const remember = useCallback((next: ReviewerChoice[]): void => {
    setChoices(next);
    if (canSubmit(next)) preferences.remember(next);
  }, [preferences]);

  const submission = useReviewSubmission(choices, refresh);

  // Previewed with the same list admission enforces, so the warning a person
  // sees before submitting and the refusal that would follow cannot disagree.
  // Asked once per distinct path set: the panel re-renders far more often than
  // the saved change set moves.
  const askedFor = useRef<string | null>(null);
  const flagSecretShapedPaths = useCallback((paths: readonly string[]): void => {
    const key = paths.join("\n");
    if (askedFor.current === key) return;
    askedFor.current = key;
    void reviewSecretShapedPaths(paths)
      .then(setSecretShapedPaths)
      .catch(() => setSecretShapedPaths([]));
  }, []);

  const latest = batches[0] ?? null;
  // From the durable projection rather than from what this surface submitted: a
  // review outlives the panel that started it, so Stop has to work for a batch
  // this mount has never heard of.
  const runningBatchId = latest?.state === "running" ? latest.id : null;
  const isReviewing = runningBatchId !== null;
  const current = useMemo(
    () => batches.find(
      (batch) => batch.state === "completed" && !!currentTreeOid && batch.treeOid === currentTreeOid,
    ) ?? null,
    [batches, currentTreeOid],
  );
  // The batch a person reads: the completed review of what is saved now when
  // there is one, and the newest batch otherwise. A review that is still
  // running does not hide the findings of the one before it.
  const displayed = current ?? latest;
  const comments = useMemo(
    () => (displayed ? commentsByBatch[displayed.id] ?? [] : []),
    [commentsByBatch, displayed],
  );
  const currentComments = useMemo(
    () => (current ? commentsByBatch[current.id] ?? [] : []),
    [commentsByBatch, current],
  );
  const findings = useMemo(
    () => groupWorkspaceReviewFindings(comments),
    [comments],
  );
  const currentFindings = useMemo(
    () => groupWorkspaceReviewFindings(currentComments),
    [currentComments],
  );
  const runCommentCounts = useMemo(
    () => Object.values(commentsByBatch).flat().reduce<Record<string, number>>((totals, comment) => {
      totals[comment.runId] = (totals[comment.runId] ?? 0) + 1;
      return totals;
    }, {}),
    [commentsByBatch],
  );

  // Badges describe the current tree only, whichever batch happens to be
  // newest. A count for an earlier version would point at lines that moved.
  const countsByPath = useMemo(
    () => currentFindings.reduce<Record<string, number>>((totals, finding) => {
      if (!finding.path) return totals;
      totals[finding.path] = (totals[finding.path] ?? 0) + 1;
      return totals;
    }, {}),
    [currentFindings],
  );
  const currentCommentCount = currentFindings.length;

  const submit = useCallback((options?: { secretsAcknowledged?: boolean }): void => {
    if (!threadId || !canSubmit(choices)) return;
    void submission.submit((identity) => reviewStartWorkspaceBatch({
      operationId: identity.operationId,
      batchId: identity.batchId,
      threadId,
      reviewers: identity.reviewers,
      secretsAcknowledged: options?.secretsAcknowledged ?? false,
    }));
  }, [choices, submission, threadId]);

  return {
    batches,
    latest,
    comments,
    findings,
    displayed,
    runCommentCounts,
    current,
    countsByPath,
    currentCommentCount,
    isReviewing,
    choices,
    setChoice: (index, next) =>
      remember(choices.map((choice, position) => (position === index ? next : choice))),
    addChoice: () => {
      if (choices.length >= MAX_REVIEWERS) return;
      remember([...choices, suggestNextChoice(choices, catalog.agents, catalog.modelsFor)]);
    },
    removeChoice: (index) => {
      if (choices.length <= 1) return;
      remember(choices.filter((_, position) => position !== index));
    },
    agents: catalog.agents,
    modelsFor: catalog.modelsFor,
    isValid: canSubmit(choices),
    isSubmitting: submission.isSubmitting,
    isPreparing: submission.isPreparing,
    error: submission.error,
    refusal: submission.refusal,
    clearRefusal: submission.clearError,
    submit,
    stop: () => void submission.stop(runningBatchId),
    secretShapedPaths,
    flagSecretShapedPaths,
    preferences,
  };
}
