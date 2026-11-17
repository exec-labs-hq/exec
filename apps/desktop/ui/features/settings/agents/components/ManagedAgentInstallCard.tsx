import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { ManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';
import { AgentInstallCard } from './AgentInstallCard.js';

interface ManagedAgentInstallCardProps {
  agent: HarnessInventoryItem;
  state: ManagedAgentSettings;
}

/** Shown while an install runs in Terminal, until the agent is found. */
export function ManagedAgentInstallCard({
  agent,
  state,
}: ManagedAgentInstallCardProps): React.JSX.Element | null {
  if (state.installingHarness !== agent.harnessId || agent.detected) return null;
  return <AgentInstallCard displayName={agent.displayName} recheckInstall={state.recheckInstall}
    dismissInstall={state.dismissInstall} checking={state.verifying}
    disabled={state.savingTarget !== null || state.startingInstall} verifyBeforeEnable />;
}
