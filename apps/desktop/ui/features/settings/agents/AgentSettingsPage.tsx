import { useState } from 'react';

import { OrchestrationSettingsGroup } from '../orchestration/public.js';
import { ManagedAgentSettingsDetail } from './components/ManagedAgentSettingsDetail.js';
import { ManagedAgentSettingsList } from './components/ManagedAgentSettingsList.js';
import { TerminalAgentSettings } from './components/TerminalAgentSettings.js';
import { useManagedAgentSettings } from './hooks/useManagedAgentSettings.js';
import { WorkerRolesSettingsGroup } from './roles/WorkerRolesSettingsGroup.js';

/** Settings composition for managed agents, with deferred terminal and skill sections retained. */
export function AgentSettingsPage(): React.JSX.Element {
  const managedAgents = useManagedAgentSettings();
  /** The open Terminal agent, or null. Independent of the managed selection. */
  const [selectedTerminalId, setSelectedTerminalId] = useState<string | null>(null);

  if (managedAgents.selected) {
    return <ManagedAgentSettingsDetail agent={managedAgents.selected} state={managedAgents} />;
  }
  if (selectedTerminalId !== null) {
    return <TerminalAgentSettings filter={managedAgents.filter} selectedId={selectedTerminalId} onSelect={setSelectedTerminalId} />;
  }
  return (
    <>
      <ManagedAgentSettingsList state={managedAgents} />
      <div className="pt-2">
        <TerminalAgentSettings
          filter={managedAgents.filter}
          selectedId={selectedTerminalId}
          onSelect={setSelectedTerminalId}
        />
      </div>
      <OrchestrationSettingsGroup />
      <WorkerRolesSettingsGroup />
    </>
  );
}
