import { useCallback, useMemo } from 'react';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { AvailableHarness } from '../../../entities/harness/model/inventory.js';
import type { CompanionPick } from '../../../platform/tauri/companion.js';
import { formatHarnessName } from '../../agents/public.js';
import { launchableSelectorTerminals, useTerminalAgentCatalog } from '../../terminal/public.js';
import type { AgentChoice } from '../model/destination.js';
import { agentChoices } from '../model/model-choices.js';
import { usePillModels, type PillModels } from './usePillModels.js';

/** Terminal choices share the selector, while their identity, dispatch, and model ownership stay distinct. */
export function useVoiceAgentPicker(
  items: readonly AvailableHarness[], agent: AgentChoice | null,
  onChoose: (agent: AgentChoice) => void, loadModels: (id: string) => Promise<readonly HarnessModel[]>,
  live: boolean, personalBot = false,
): PillModels & { terminalName: string | null } {
  const { items: catalog, managed: managedTerminals } = useTerminalAgentCatalog();
  const terminals = useMemo(
    () => personalBot ? [] : launchableSelectorTerminals({ items: catalog, managed: managedTerminals }),
    [catalog, managedTerminals, personalBot],
  );
  const terminal = agent?.kind === 'terminal' ? terminals.find(item => item.id === agent.harnessId) : undefined;
  const managed = usePillModels(items, agent?.kind === 'terminal' ? null : agent, onChoose, loadModels, live, personalBot);
  // A bound Task can outlive its inventory entry. Keep its identity as a no-op row so native can
  // validate the selected member while ready replacements remain available.
  const unlistedManaged = agent !== null && agent.kind !== 'terminal' && !items.some(item => item.harnessId === agent.harnessId);
  const agents = useMemo(() => agentChoices([
    ...(unlistedManaged && agent ? [{ harnessId: agent.harnessId, name: formatHarnessName(agent.harnessId) }] : []),
    ...items.map(item => ({ harnessId: item.harnessId, name: item.displayName || formatHarnessName(item.harnessId) })),
    ...terminals.map(item => ({ harnessId: item.id, name: item.displayName })),
  ], agent?.harnessId ?? null), [items, terminals, agent?.harnessId, unlistedManaged]);
  const choose = useCallback((pick: CompanionPick) => {
    if (pick.kind === 'agent') {
      if (!agents.some(item => item.id === pick.id)) return;
      if (unlistedManaged && pick.id === agent?.harnessId) return;
      if (terminals.some(item => item.id === pick.id)) {
        onChoose({ kind: 'terminal', harnessId: pick.id, modelId: null });
        return;
      }
      if (agent?.kind === 'terminal') {
        onChoose({ harnessId: pick.id, modelId: null });
        return;
      }
    }
    managed.choose(pick);
  }, [agents, terminals, onChoose, agent?.kind, agent?.harnessId, unlistedManaged, managed.choose]);
  return {
    ...managed,
    offer: unlistedManaged || terminals.length > 0 || agent?.kind === 'terminal' ? { ...(managed.offer ?? {}), agents } : managed.offer,
    terminalName: terminal ? `${terminal.displayName} (Terminal)` : null,
    choose,
  };
}
