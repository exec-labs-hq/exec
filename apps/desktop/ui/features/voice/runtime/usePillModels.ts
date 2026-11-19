import { useCallback, useMemo } from 'react';

import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { AvailableHarness } from '../../../entities/harness/model/inventory.js';
import type { CompanionState, CompanionPick } from '../../../platform/tauri/companion.js';
import { formatHarnessName } from '../../agents/public.js';
import { modelEffortLabel, useModelEffort } from '../../conversations/model-effort-public.js';
import type { AgentChoice } from '../model/destination.js';
import { agentChoices, currentModelId, modelChoices } from '../model/model-choices.js';
import { boundModelChoices } from '../model/bound-model-choices.js';
import { hasModelCatalog, useHarnessModels } from './useHarnessModels.js';

export interface PillModels {
  /** What to add to the pill's state, or null when nothing can be picked right now. */
  offer: Pick<CompanionState, 'agents' | 'models' | 'model' | 'effort'> | null;
  /** The display name of the model doing the work, for the pill's tooltip. */
  modelName: string | null;
  /** The agent has models to offer that are still being read, so `offer` has no models yet. */
  waiting: boolean;
  /** Act on an agent, model or effort pick. Anything the pill was not offered is ignored. */
  choose: (pick: CompanionPick) => void;
}

/**
 * The agents, models and effort the pill offers, and what picking one does.
 *
 * Why: who does a spoken request is the same agent and model the call already resolved, so the lists
 * mark that one and a pick goes back through the same choice the destination uses. The models are the
 * current agent's own catalog, read the way the Composer reads it. Effort is the model's own ladder
 * and is shared with the Composer, so a rung picked here is the rung typed messages use too, and the
 * pill can only show a rung the current model really offers. A different agent or model applies to the
 * next spoken request, leaving work already running intact. Catalogs are read only while the call is `live`.
 */
export function usePillModels(
  items: readonly AvailableHarness[],
  agent: AgentChoice | null,
  onChooseAgent: (agent: AgentChoice) => void,
  loadModels: (harnessId: string) => Promise<readonly HarnessModel[]>,
  live: boolean,
  preserveBinding = false,
): PillModels {
  const item = agent ? items.find((entry) => entry.harnessId === agent.harnessId) ?? null : null;
  const catalog = useHarnessModels(item, loadModels, live, agent?.harnessId);
  const bindingModel = agent?.modelId;
  const bound = useMemo(() => preserveBinding ? boundModelChoices(catalog, bindingModel, modelEffortLabel) : null,
    [catalog, bindingModel, preserveBinding]);
  const currentId = bound?.currentId ?? currentModelId(catalog, agent);
  const catalogId = preserveBinding ? bindingModel ?? null : currentId;
  const model = catalogId === null ? null : catalog.find((candidate) => candidate.id === catalogId) ?? null;
  const { effort, setEffort } = useModelEffort(model);

  const agents = useMemo(() => agentChoices(
    items.map((entry) => ({ harnessId: entry.harnessId, name: entry.displayName || formatHarnessName(entry.harnessId) })),
    agent?.harnessId ?? null,
  ), [items, agent?.harnessId]);
  const models = useMemo(() => bound?.models ?? modelChoices(catalog, currentId, modelEffortLabel), [bound, catalog, currentId]);
  const current = models.find((entry) => entry.id === currentId);
  // A rung is only ever shown if it is on the ladder the pill was given, or the shell refuses the state.
  const shownEffort = effort !== null && current?.efforts?.some((rung) => rung.id === effort) ? effort : undefined;

  const offer = useMemo(() => {
    const pickAgent = agents.length > 1;
    if (!pickAgent && models.length === 0) return null;
    return {
      ...(pickAgent ? { agents } : {}),
      ...(models.length > 0 ? { models } : {}),
      ...(current === undefined ? {} : { model: current.id }),
      ...(shownEffort === undefined ? {} : { effort: shownEffort }),
    };
  }, [agents, models, current, shownEffort]);

  const choose = useCallback(({ kind, id }: CompanionPick): void => {
    if (kind === 'agent') {
      if (id !== agent?.harnessId && agents.some((entry) => entry.id === id)) onChooseAgent({ harnessId: id, modelId: null });
    } else if (kind === 'model') {
      if (id !== currentId && agent !== null && models.some((entry) => entry.id === id)) {
        onChooseAgent({ harnessId: agent.harnessId, modelId: id === bound?.defaultId ? null : id });
      }
    } else if (kind === 'effort' && current?.efforts?.some((rung) => rung.id === id)) {
      setEffort(id);
    }
  }, [agent, agents, models, current, currentId, bound?.defaultId, onChooseAgent, setEffort]);
  const waiting = live && item !== null && hasModelCatalog(item) && catalog.length === 0;
  return { offer, modelName: preserveBinding ? current?.name ?? null : model?.displayName ?? null, waiting, choose };
}
