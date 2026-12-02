import { useCallback, useState } from 'react';
import { OrchestrationGlyph } from '../../../components/icons/index.js';
import { SettingsHeader } from '../primitives/public.js';
import { WorkerRolesSettingsGroup } from '../agents/roles/WorkerRolesSettingsGroup.js';
import { OrchestrationSettingsGroup } from './OrchestrationSettingsGroup.js';

/** Settings composition for delegation and the worker roles it can use. */
export function OrchestrationSettingsPage(): React.JSX.Element {
  const [rolesRevision, setRolesRevision] = useState(0);
  const reloadRoles = useCallback(() => setRolesRevision((revision) => revision + 1), []);

  return (
    <>
      <SettingsHeader
        id="orchestration-heading"
        title="Orchestration"
        description="Configure how managed chats delegate work and the worker roles they can use."
        icon={OrchestrationGlyph}
      />
      <OrchestrationSettingsGroup onRecovered={reloadRoles} />
      <WorkerRolesSettingsGroup reloadKey={rolesRevision} />
    </>
  );
}
