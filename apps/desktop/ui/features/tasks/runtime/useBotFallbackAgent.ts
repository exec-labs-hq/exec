import { DEFAULT_AGENT_ID, readLastChatAgent, useReadyHarnesses } from '../../agents/public.js';
import type { BotCreationAgent } from './usePersonalBotCreation.js';

/**
 * The coding agent a new bot runs on when the person has not picked one, each on its remembered or
 * default model. Order: the last agent they chatted with, else the product default (Antigravity),
 * else the first ready one. A first run has no history worth honouring, so there the product default
 * comes first. Only ready agents are ever chosen.
 * Shared by the setup dialog and onboarding so both choose the same engine.
 */
export function useBotFallbackAgent({ firstRun = false }: { firstRun?: boolean } = {}) {
  const { items, status } = useReadyHarnesses();
  const last = readLastChatAgent();
  const remembered = last ? items.find(item => item.harnessId === last.harnessId) : undefined;
  const preferred = items.find(item => item.harnessId === DEFAULT_AGENT_ID);
  const chosen = (firstRun ? preferred ?? remembered : remembered ?? preferred) ?? items[0];
  const rememberedModel = chosen && chosen === remembered && last?.modelId
    && (!chosen.models?.length || chosen.models.some(m => m.id === last.modelId))
    ? last.modelId : undefined;
  const fallback: BotCreationAgent | null = chosen ? {
    harnessId: chosen.harnessId,
    modelId: rememberedModel ?? chosen.models?.find(model => model.isDefault)?.id ?? chosen.models?.[0]?.id ?? null,
  } : null;
  return { items, status, fallback, chosen };
}
