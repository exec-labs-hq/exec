import { useCallback, useMemo } from 'react';

import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { AvailableHarness } from '../../../entities/harness/model/inventory.js';
import type { CompanionState, CompanionPick } from '../../../platform/tauri/companion.js';
import { formatHarnessName } from '../../agents/public.js';
import { modelEffortLabel, useModelEffort } from '../../conversations/model-effort-public.js';
import type { AgentChoice } from '../model/destination.js';
import { agentChoices, currentModelId, modelChoices } from '../model/model-choices.js';
import { useHarnessModels } from './useHarnessModels.js';

export interface PillModels {
  /** What to add to the pill's state, or null when nothing can be picked right now. */
  offer: Pick<CompanionState, 'agents' | 'models' | 'model' | 'effort'> | null;
  /** The display name of the model doing the work, for the pill's tooltip. */
  modelName: string | null;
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
 * pill can only show a rung the current model really offers. `agentFixed` is true when the agent cannot
 * change (an open Task keeps its own): the pill then offers only the current model, for its effort, which
 * the Task's next message uses too. Catalogs are read only while the call is `live`.
 */
export function usePillModels(
  items: readonly AvailableHarness[],
  agent: AgentChoice | null,
  agentFixed: boolean,
  onChooseAgent: (agent: AgentChoice) => void,
  loadModels: (harnessId: string) => Promise<readonly HarnessModel[]>,
  live: boolean,
): PillModels {
  const item = agent ? items.find((entry) => entry.harnessId === agent.harnessId) ?? null : null;
  const catalog = useHarnessModels(item, loadModels, live);
  const currentId = currentModelId(catalog, agent);
  const model = currentId === null ? null : catalog.find((candidate) => candidate.id === currentId) ?? null;
  const { effort, setEffort } = useModelEffort(model);

  const agents = useMemo(() => agentChoices(
    items.map((entry) => ({ harnessId: entry.harnessId, name: entry.displayName || formatHarnessName(entry.harnessId) })),
    agent?.harnessId ?? null,
  ), [items, agent?.harnessId]);
  const models = useMemo(() => {
    const all = modelChoices(catalog, currentId, modelEffortLabel);
    // A fixed model with no effort ladder leaves nothing to change, so nothing is offered.
    return agentFixed ? all.filter((entry) => entry.id === currentId && entry.efforts !== undefined) : all;
  }, [catalog, currentId, agentFixed]);
  const current = models.find((entry) => entry.id === currentId);
  // A rung is only ever shown if it is on the ladder the pill was given, or the shell refuses the state.
  const shownEffort = effort !== null && current?.efforts?.some((rung) => rung.id === effort) ? effort : undefined;

  const offer = useMemo(() => {
    const pickAgent = !agentFixed && agents.length > 1 && agent !== null && agents.some((entry) => entry.id === agent.harnessId);
    if (!pickAgent && models.length === 0) return null;
    return {
      ...(pickAgent ? { agents } : {}),
      ...(models.length > 0 ? { models } : {}),
      ...(current === undefined ? {} : { model: current.id }),
      ...(shownEffort === undefined ? {} : { effort: shownEffort }),
    };
  }, [agentFixed, agent, agents, models, current, shownEffort]);

  const choose = useCallback(({ kind, id }: CompanionPick): void => {
    if (kind === 'agent') {
      if (agentFixed) return;
      if (agents.some((entry) => entry.id === id)) onChooseAgent({ harnessId: id, modelId: null });
    } else if (kind === 'model') {
      if (!agentFixed && agent !== null && models.some((entry) => entry.id === id)) onChooseAgent({ harnessId: agent.harnessId, modelId: id });
    } else if (kind === 'effort' && current?.efforts?.some((rung) => rung.id === id)) {
      setEffort(id);
    }
  }, [agentFixed, agent, agents, models, current, onChooseAgent, setEffort]);
  return { offer, modelName: model?.displayName ?? null, choose };
}
