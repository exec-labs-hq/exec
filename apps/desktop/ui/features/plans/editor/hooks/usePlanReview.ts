/** Final Plan editor review submission ownership.
 * The plan rail's review state.
 *
 * Separate from `usePlanAgent` on purpose. The composer's agent and the review
 * reviewers are two different decisions - a person may draft with one agent and
 * want a different one to critique the result - and sharing one selection made
 * changing either quietly change the other.
 *
 * This hook owns a selection and a submission. It owns no session, no timer,
 * and no terminal outcome: those belong to the native coordinator, and what the
 * reviewers concluded arrives through the plan detail projection.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  reviewStartPlanBatch,
  useWorkspaceReviewHarnessCatalog,
  useWorkspaceReviewPreferences,
  useWorkspaceReviewSubmission,
} from '../../../reviews/public.js';
import { getPlanHarnessModels } from '../../../../platform/tauri/harness/catalog.js';
import type { PlanDetail } from '../../model/contracts.js';
import type { PlanWorktreeBinding } from '../../model/runtime.js';
import {
  MAX_REVIEWERS,
  canSubmit,
  reconcileChoices,
  suggestNextChoice,
  type ReviewerChoice,
} from '../../../reviews/public.js';

export interface PlanReview {
  choices: ReviewerChoice[];
  setChoice: (index: number, next: ReviewerChoice) => void;
  addChoice: () => void;
  removeChoice: (index: number) => void;
  agents: ReturnType<typeof useWorkspaceReviewHarnessCatalog>["agents"];
  modelsFor: ReturnType<typeof useWorkspaceReviewHarnessCatalog>["modelsFor"];
  /** Whether a submission is currently possible, ignoring plan readiness. */
  isValid: boolean;
  isSubmitting: boolean;
  /** True while native is admitting the batch, before any run exists. */
  isPreparing: boolean;
  error: string | null;
  submit: () => void;
  stop: () => void;
  /** True while any reviewer for the current revision is unfinished. */
  isReviewing: boolean;
}

export function usePlanReview({
  organizationId,
  detail,
  binding,
  userId,
  isOwner,
  reload,
}: {
  organizationId: string | null;
  detail: PlanDetail | null;
  binding: PlanWorktreeBinding | null;
  userId: string | undefined;
  isOwner: boolean;
  reload: () => Promise<void>;
}): PlanReview {
  const planId = detail?.plan.id ?? null;
  const preferences = useWorkspaceReviewPreferences(userId, "plan");
  const loadModels = useMemo(
    () => (binding?.repositoryId
      ? (harnessId: string) => getPlanHarnessModels(binding.planId, binding.repositoryId!, harnessId)
      : null),
    [binding],
  );
  const catalog = useWorkspaceReviewHarnessCatalog(loadModels);
  const [choices, setChoices] = useState<ReviewerChoice[]>([]);
  const [restoredFor, setRestoredFor] = useState<string | null>(null);

  // Restore once per plan, as soon as there is an inventory to validate against.
  // Re-running on every catalog change would overwrite an edit in progress.
  useEffect(() => {
    if (!planId || catalog.agents.length === 0 || restoredFor === planId) return;
    setRestoredFor(planId);
    setChoices(reconcileChoices(preferences.saved, catalog.agents, catalog.modelsFor));
  }, [catalog.agents, catalog.modelsFor, planId, preferences.saved, restoredFor]);

  // Load the catalog for whatever is selected, including a restored selection
  // whose models have never been fetched on this machine.
  useEffect(() => {
    for (const choice of choices) catalog.ensureModels(choice.harnessId);
  }, [catalog, choices]);

  // Fill in a default model once an agent's catalog arrives, so a restored row
  // does not sit incomplete behind a request the person cannot see.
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

  const setChoice = useCallback((index: number, next: ReviewerChoice): void => {
    remember(choices.map((choice, position) => (position === index ? next : choice)));
  }, [choices, remember]);

  const addChoice = useCallback((): void => {
    if (choices.length >= MAX_REVIEWERS) return;
    remember([...choices, suggestNextChoice(choices, catalog.agents, catalog.modelsFor)]);
  }, [catalog, choices, remember]);

  const removeChoice = useCallback((index: number): void => {
    if (choices.length <= 1) return;
    remember(choices.filter((_, position) => position !== index));
  }, [choices, remember]);

  const onAdmitted = useCallback(() => {
    void reload().catch(() => undefined);
  }, [reload]);
  const submission = useWorkspaceReviewSubmission(choices, onAdmitted);

  const revision = detail?.plan.confirmedPlanRevisionId ?? null;
  // Read from the durable projection rather than from what this surface
  // submitted: a review outlives the page that started it, so Stop has to work
  // for a batch this mount has never heard of.
  const runningBatchId = detail?.reviewRuns.find(
    (run) => run.planRevisionId === revision && (run.state === "queued" || run.state === "running"),
  )?.batchId ?? null;
  const isReviewing = runningBatchId !== null;

  const submit = useCallback((): void => {
    if (!organizationId || !binding || !detail || !revision || !canSubmit(choices)) return;
    void submission.submit((identity) => reviewStartPlanBatch({
      operationId: identity.operationId,
      batchId: identity.batchId,
      organizationId,
      planId: detail.plan.id,
      slug: detail.plan.slug,
      worktreePath: binding.worktreePath,
      planRevisionId: revision,
      reviewers: identity.reviewers,
    }));
  }, [binding, choices, detail, organizationId, revision, submission]);

  return {
    choices,
    setChoice,
    addChoice,
    removeChoice,
    agents: catalog.agents,
    modelsFor: catalog.modelsFor,
    isValid: canSubmit(choices),
    isSubmitting: submission.isSubmitting,
    isPreparing: submission.isPreparing,
    error: submission.error,
    submit,
    stop: () => void submission.stop(runningBatchId),
    isReviewing,
  };
}
