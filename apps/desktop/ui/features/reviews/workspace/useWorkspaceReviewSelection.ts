import { useCallback, useEffect, useState } from 'react';

import { reviewStartWorkspaceBatch } from '../api.js';
import {
  MAX_REVIEWERS,
  canSubmit,
  reconcileChoices,
  suggestNextChoice,
  type ReviewerChoice,
} from '../model/reviewer-selection.js';
import type { ReviewPreferences } from '../model/workspace-review.js';
import { useWorkspaceReviewHarnessCatalog } from './useWorkspaceReviewHarnessCatalog.js';
import { useWorkspaceReviewSubmission } from './useWorkspaceReviewSubmission.js';

export interface WorkspaceReviewSelection {
  agents: ReturnType<typeof useWorkspaceReviewHarnessCatalog>['agents'];
  choices: ReviewerChoice[];
  isValid: boolean;
  preferences: ReviewPreferences;
  modelsFor: ReturnType<typeof useWorkspaceReviewHarnessCatalog>['modelsFor'];
  setChoice: (index: number, next: ReviewerChoice) => void;
  addChoice: () => void;
  removeChoice: (index: number) => void;
  submission: ReturnType<typeof useWorkspaceReviewSubmission>;
}

/** Owns reviewer selection, durable preference restoration, and admission. */
export function useWorkspaceReviewSelection({
  catalog,
  preferences,
  refresh,
  threadId,
}: {
  catalog: ReturnType<typeof useWorkspaceReviewHarnessCatalog>;
  preferences: ReviewPreferences;
  refresh: () => void;
  threadId: string | null;
}): WorkspaceReviewSelection {
  const [choices, setChoices] = useState<ReviewerChoice[]>([]);
  const [restoredFor, setRestoredFor] = useState<string | null>(null);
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
  const submission = useWorkspaceReviewSubmission(choices, refresh);
  return {
    agents: catalog.agents,
    choices,
    isValid: canSubmit(choices),
    preferences,
    modelsFor: catalog.modelsFor,
    setChoice: (index, next) => remember(choices.map((choice, position) => position === index ? next : choice)),
    addChoice: () => {
      if (choices.length >= MAX_REVIEWERS) return;
      remember([...choices, suggestNextChoice(choices, catalog.agents, catalog.modelsFor)]);
    },
    removeChoice: (index) => {
      if (choices.length <= 1) return;
      remember(choices.filter((_, position) => position !== index));
    },
    submission,
  };
}
