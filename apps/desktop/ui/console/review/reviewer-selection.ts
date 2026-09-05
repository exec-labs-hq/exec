/**
 * The reviewer set a person submits, and the rules that keep it valid.
 *
 * Kept as pure functions with no React and no storage so both review surfaces
 * share one definition of "a valid submission". The plan rail and the workspace
 * panel look different; what counts as three distinct reviewers must not.
 */
import type { HarnessInventoryItem, HarnessModel } from "../../../../../packages/core/src/harness-host/protocol.js";

/** The product ceiling, mirrored from the coordinator and the plans service. */
export const MAX_REVIEWERS = 3;

/** One row of the picker. */
export interface ReviewerChoice {
  harnessId: string;
  modelId: string;
}

/** Where a remembered selection belongs. */
export type ReviewDestination = "plan" | "workspace";

/**
 * Two reviewers are the same reviewer when both halves match.
 *
 * The same agent on two different models is two genuinely different opinions
 * and is allowed; the same pair twice is two provider charges for one.
 */
export function sameReviewer(left: ReviewerChoice, right: ReviewerChoice): boolean {
  return left.harnessId === right.harnessId && left.modelId === right.modelId;
}

/** A row is complete when both halves are chosen. */
export function isComplete(choice: ReviewerChoice): boolean {
  return choice.harnessId.trim() !== "" && choice.modelId.trim() !== "";
}

/**
 * Which rows duplicate an earlier row.
 *
 * Returns indices rather than a boolean so the picker can mark the offending
 * row instead of disabling the whole form with an unexplained error.
 */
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

/** A submission is valid when every visible row is complete and distinct. */
export function canSubmit(choices: readonly ReviewerChoice[]): boolean {
  return choices.length >= 1
    && choices.length <= MAX_REVIEWERS
    && choices.every(isComplete)
    && duplicateIndices(choices).size === 0;
}

/**
 * Reconcile a remembered selection against what is installed right now.
 *
 * A saved reviewer can disappear between sessions: an agent is uninstalled, a
 * model is retired, a subscription lapses. Restoring it anyway would offer a
 * choice that fails at admission, so an unavailable pair is dropped rather than
 * shown. If nothing survives, one ready default fills the first row, because an
 * empty picker looks broken rather than empty.
 *
 * `modelsFor` answers with the models known for a harness. An empty answer means
 * "not loaded yet", not "none exist", so a pair is kept when its harness is
 * ready and its models have not been fetched: discarding it would silently
 * forget a valid choice while the catalog was still in flight.
 */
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
    if (models !== undefined && models.length > 0
      && !models.some((model) => model.id === choice.modelId)) continue;
    if (restored.some((other) => sameReviewer(other, choice))) continue;
    restored.push(choice);
  }
  if (restored.length > 0) return restored;
  const fallback = available[0];
  if (!fallback) return [];
  const models = modelsFor(fallback.harnessId) ?? fallback.models ?? [];
  const model = models.find((entry) => entry.isDefault) ?? models[0];
  return [{ harnessId: fallback.harnessId, modelId: model?.id ?? "" }];
}

/**
 * The next reviewer to add, avoiding a pair already chosen.
 *
 * Adding a row that is immediately marked as a duplicate is a worse first
 * impression than adding one that is simply incomplete, so a distinct agent is
 * preferred and an empty row is the honest fallback.
 */
export function suggestNextChoice(
  current: readonly ReviewerChoice[],
  available: readonly HarnessInventoryItem[],
  modelsFor: (harnessId: string) => readonly HarnessModel[] | undefined,
): ReviewerChoice {
  for (const item of available) {
    if (current.some((choice) => choice.harnessId === item.harnessId)) continue;
    const models = modelsFor(item.harnessId) ?? item.models ?? [];
    const model = models.find((entry) => entry.isDefault) ?? models[0];
    return { harnessId: item.harnessId, modelId: model?.id ?? "" };
  }
  return { harnessId: "", modelId: "" };
}

/** How many independent provider turns this selection will consume. */
export function reviewerCountSentence(count: number): string {
  return count === 1
    ? "Starts 1 reviewer using its configured provider."
    : `Starts ${count} independent reviewers using their configured providers.`;
}
