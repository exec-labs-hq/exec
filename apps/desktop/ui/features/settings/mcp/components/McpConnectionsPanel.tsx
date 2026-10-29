import { useState } from 'react';
import { SettingsButton, SettingsEmpty, SettingsError, SettingsGroup, SettingsRow } from '../../primitives/public.js';
import { useMcpClients } from '../runtime/useMcpClients.js';
import { McpApprovalForm } from './McpApprovalForm.js';
import { McpDisclosure } from './McpControls.js';
import { McpConnectionCard } from './McpConnectionCard.js';

export function McpConnectionsPanel(): React.JSX.Element {
  const state = useMcpClients();
  const [adding, setAdding] = useState(false);
  const currentConnections = state.connections.filter((connection) => connection.status === 'active' || connection.status === 'needs_approval');
  const pastConnections = state.connections.filter((connection) => connection.status === 'expired' || connection.status === 'revoked');
  return <>
    {state.error && <SettingsError message={state.error} />}
    <div className="mt-6">
      <SettingsRow title="Use Exec tools in another app" description="Keep Exec open while connected." control={<>
        <SettingsButton label="Refresh" busy={state.busy} onClick={() => { void state.refresh(); }} />
        <SettingsButton label={adding ? 'Cancel' : 'Add connection'} disabled={state.busy} variant={adding ? 'secondary' : 'primary'} onClick={() => setAdding((current) => !current)} />
      </>} />
    </div>
    {state.connections.length === 0 && !adding && <SettingsGroup>
      <SettingsEmpty title={state.busy ? 'Loading connections' : 'No connections yet'} description="Add a connection, choose its access, then follow the setup instructions in your coding app." />
    </SettingsGroup>}
    {adding && <McpApprovalForm workspace={state.workspace} busy={state.busy} onApprove={async (approval) => {
      const created = await state.approve(approval);
      if (created) setAdding(false);
      return created;
    }} />}
    {currentConnections.map((connection) => <McpConnectionCard key={connection.connectionId} connection={connection} busy={state.busy} onRevoke={state.revoke} />)}
    {pastConnections.length > 0 && <McpDisclosure className="mt-6" label={`Inactive connections (${pastConnections.length})`}>
      {pastConnections.map((connection) => <McpConnectionCard key={connection.connectionId} connection={connection} busy={state.busy} onRevoke={state.revoke} />)}
    </McpDisclosure>}
  </>;
}
