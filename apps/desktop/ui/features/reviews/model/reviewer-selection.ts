import type { HarnessInventoryItem, HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';

export const MAX_REVIEWERS = 3;

export interface ReviewerChoice {
  harnessId: string;
  modelId: string;
}

/** Where a remembered reviewer selection belongs. */
export type ReviewDestination = 'plan' | 'workspace';

export function sameReviewer(left: ReviewerChoice, right: ReviewerChoice): boolean {
  return left.harnessId === right.harnessId && left.modelId === right.modelId;
}

export function isComplete(choice: ReviewerChoice): boolean {
  return choice.harnessId.trim() !== '' && choice.modelId.trim() !== '';
}

export function duplicateIndices(choices: readonly ReviewerChoice[]): Set<number> {
  const duplicates = new Set<number>();
  choices.forEach((choice, index) => {
    if (!isComplete(choice)) return;
    const earlier = choices.findIndex((other, otherIndex) =>
      otherIndex < index && isComplete(other) && sameReviewer(other, choice));
    if (earlier >= 0) duplicates.add(index);
  });
  return duplicates;
}

export function canSubmit(choices: readonly ReviewerChoice[]): boolean {
  return choices.length >= 1 && choices.length <= MAX_REVIEWERS
    && choices.every(isComplete) && duplicateIndices(choices).size === 0;
}

export function reconcileChoices(
  saved: readonly ReviewerChoice[],
  available: readonly HarnessInventoryItem[],
  modelsFor: (harnessId: string) => readonly HarnessModel[] | undefined,
): ReviewerChoice[] {
  const restored: ReviewerChoice[] = [];
  for (const choice of saved) {
    if (restored.length >= MAX_REVIEWERS) break;
    if (!available.some((item) => item.harnessId === choice.harnessId)) continue;
    const models = modelsFor(choice.harnessId);
    if (models !== undefined && models.length > 0 && !models.some((model) => model.id === choice.modelId)) continue;
    if (!restored.some((other) => sameReviewer(other, choice))) restored.push(choice);
  }
  if (restored.length > 0) return restored;
  const fallback = available[0];
  if (!fallback) return [];
  const models = modelsFor(fallback.harnessId) ?? fallback.models ?? [];
  const model = models.find((entry) => entry.isDefault) ?? models[0];
  return [{ harnessId: fallback.harnessId, modelId: model?.id ?? '' }];
}

export function suggestNextChoice(
  current: readonly ReviewerChoice[],
  available: readonly HarnessInventoryItem[],
  modelsFor: (harnessId: string) => readonly HarnessModel[] | undefined,
): ReviewerChoice {
  for (const item of available) {
    if (current.some((choice) => choice.harnessId === item.harnessId)) continue;
    const models = modelsFor(item.harnessId) ?? item.models ?? [];
    const model = models.find((entry) => entry.isDefault) ?? models[0];
    return { harnessId: item.harnessId, modelId: model?.id ?? '' };
  }
  return { harnessId: '', modelId: '' };
}

export function reviewerCountSentence(count: number): string {
  return count === 1
    ? 'Starts 1 reviewer using its configured provider.'
    : `Starts ${count} independent reviewers using their configured providers.`;
}
