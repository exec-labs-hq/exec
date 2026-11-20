/** Immutable execution binding resolved from the owned bot, independent of the open project. */
export interface PersonalBotEngine {
  scopeId: string;
  harnessId: string;
  modelId: string | null;
}
