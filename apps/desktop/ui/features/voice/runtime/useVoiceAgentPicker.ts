import { useCallback, useMemo } from 'react';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { AvailableHarness } from '../../../entities/harness/model/inventory.js';
import type { CompanionPick } from '../../../platform/tauri/companion.js';
import { formatHarnessName } from '../../agents/public.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from '../../terminal/public.js';
import type { AgentChoice } from '../model/destination.js';
import { agentChoices } from '../model/model-choices.js';
import { usePillModels, type PillModels } from './usePillModels.js';

/** Terminal choices share the selector, while their identity, dispatch, and model ownership stay distinct. */
export function useVoiceAgentPicker(
  items: readonly AvailableHarness[], agent: AgentChoice | null, locked: AgentChoice | null,
  onChoose: (agent: AgentChoice) => void, loadModels: (id: string) => Promise<readonly HarnessModel[]>,
  live: boolean, tasks: boolean,
): PillModels & { terminalName: string | null } {
  const { items: catalog } = useTerminalAgentCatalog();
  const terminals = useMemo(() => launchableTerminalAgents(catalog), [catalog]);
  const terminal = agent?.kind === 'terminal' ? terminals.find(item => item.id === agent.harnessId) : undefined;
  const managed = usePillModels(items, agent?.kind === 'terminal' ? null : agent, locked !== null, onChoose, loadModels, live);
  const agents = useMemo(() => agentChoices([
    ...items.filter(item => locked === null || item.harnessId === locked.harnessId)
      .map(item => ({ harnessId: item.harnessId, name: item.displayName || formatHarnessName(item.harnessId) })),
    ...terminals.map(item => ({ harnessId: item.id, name: `${item.displayName} (Terminal${tasks ? ' - choose a project' : ''})` })),
  ], agent?.harnessId ?? null), [items, locked, terminals, tasks, agent?.harnessId]);
  const choose = useCallback((pick: CompanionPick) => {
    if (pick.kind === 'agent') {
      if (!agents.some(item => item.id === pick.id)) return;
      if (terminals.some(item => item.id === pick.id)) {
        onChoose({ kind: 'terminal', harnessId: pick.id, modelId: null });
        return;
      }
      if (agent?.kind === 'terminal') {
        onChoose(locked ?? { harnessId: pick.id, modelId: null });
        return;
      }
    }
    managed.choose(pick);
  }, [agents, terminals, onChoose, agent?.kind, locked, managed.choose]);
  return {
    ...managed,
    offer: terminals.length > 0 || agent?.kind === 'terminal' ? { ...(managed.offer ?? {}), agents } : managed.offer,
    terminalName: terminal ? `${terminal.displayName} (Terminal)` : null,
    choose,
  };
}
