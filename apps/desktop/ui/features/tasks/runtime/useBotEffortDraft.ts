import { useEffect, useState } from 'react';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { useModelEffort } from '../../conversations/model-effort-public.js';
import type { PersonalBotEngine } from '../model/personal-bot-engine.js';
import { useBotCreationModels } from './useBotCreationModels.js';

/** Stage a shared model preference locally; cancelling the bot editor must not change it. */
export function useBotEffortDraft(accountId: string | null, conversationId: string, engine?: PersonalBotEngine) {
  // Discover the bound agent's catalog fresh; this never changes its immutable model selection.
  const catalog = useBotCreationModels(accountId, engine?.scopeId ?? null, engine ? {
    harnessId: engine.harnessId, capabilities: { modelSelection: 'new_session' }, models: [],
  } : null);
  const model = (engine?.modelId ? catalog.models.find(item => item.id === engine.modelId)
    : catalog.models.find(item => item.isDefault) ?? catalog.models[0]) ?? null;
  const owner = JSON.stringify([accountId, conversationId, engine?.scopeId, engine?.harnessId, model?.id]);
  return { model, loading: catalog.loading, error: catalog.error, retry: catalog.retry,
    ...useStagedModelEffort(accountId ? owner : null, model) };
}

/** Share the save/cancel semantics across both Bot dialogs. */
export function useStagedModelEffort(owner: string | null, model: HarnessModel | null) {
  const shared = useModelEffort(model);
  const [draft, setDraft] = useState<{ owner: string; value: string } | null>(null);
  useEffect(() => { setDraft(null); }, [owner]);
  const effort = draft?.owner === owner && shared.efforts.some(item => item.id === draft.value)
    ? draft.value : shared.effort;
  const dirty = effort !== shared.effort;
  return {
    effort, efforts: shared.efforts, dirty,
    setEffort: (value: string): void => {
      if (owner && shared.efforts.some(item => item.id === value)) setDraft({ owner, value });
    },
    commit: (): void => { if (owner && dirty && effort) shared.setEffort(effort); },
  };
}
