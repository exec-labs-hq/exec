import { useState } from 'react';
import {
  LOCAL_HOST_ID,
  isRemoteHostId,
  useSshHosts,
} from '../../../../entities/ssh-host/public.js';
import {
  USER_MCP_AGENTS,
  type UserMcpServer,
  type UserMcpServerInput,
} from '../../../../platform/tauri/user-mcp-servers.js';
import { RunOnSelector } from '../../../hosts/public.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsRow,
  SettingsStatus,
} from '../../primitives/public.js';
import { useUserMcpServers } from '../runtime/useUserMcpServers.js';
import { McpServerForm } from './McpServerForm.js';

function inputFromServer(server: UserMcpServer): UserMcpServerInput {
  return {
    id: server.id,
    name: server.name,
    harnessId: server.harnessId,
    enabled: server.enabled,
    type: server.type,
    ...(server.type === 'http'
      ? { url: server.url ?? '' }
      : { command: server.command ?? '', args: server.args ?? [] }),
  };
}

function serverAgentLabel(harnessId: string): string {
  const agent = USER_MCP_AGENTS.find((candidate) => candidate.value === harnessId);
  return agent ? `${agent.label} - ${agent.kind === 'terminal' ? 'Terminal agent' : 'Managed agent'}` : harnessId;
}

export function McpServersPanel(): React.JSX.Element {
  const { hostById } = useSshHosts();
  const [hostId, setHostId] = useState<string>(LOCAL_HOST_ID);
  const selectedHost = isRemoteHostId(hostId) ? hostById(hostId) : null;
  const remoteOffline = isRemoteHostId(hostId) && selectedHost?.state !== 'connected';

  const state = useUserMcpServers(hostId, !remoteOffline);
  const [editing, setEditing] = useState<UserMcpServer | null | undefined>();
  const [removing, setRemoving] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const visibleError = state.error && state.error !== dismissedError ? state.error : null;

  const handleHostChange = (nextHostId: string): void => {
    setHostId(nextHostId);
    setEditing(undefined);
    setRemoving(null);
    setConfirmingReset(false);
    setDismissedError(null);
  };

  return (
    <>
      <SettingsGroup overflowVisible>
        <div className="px-3.5 py-3">
          <RunOnSelector value={hostId} onChange={handleHostChange} label="Host" />
          <p className="mt-1.5 type-hint normal-case tracking-normal text-muted-foreground">
            Owner-approved servers apply to interactive chats and terminals on the selected host. Automated Loops require separate per-Loop approval in Loop settings.
          </p>
        </div>
        {remoteOffline && (
          <SettingsRow
            title={`${selectedHost?.label ?? 'SSH host'} is offline`}
            description="Reconnect this SSH host in Settings > Hosts to view or edit its MCP tool servers."
            control={<SettingsStatus label="Offline" tone="neutral" />}
          />
        )}
      </SettingsGroup>

      <div className="mt-6">
        <SettingsRow
          title="Your tool servers"
          description="Add tools for your managed or terminal agents."
          control={
            <>
              <SettingsButton
                label="Refresh"
                busy={state.busy}
                disabled={remoteOffline}
                onClick={() => {
                  setDismissedError(null);
                  void state.refresh().then((loaded) => {
                    if (loaded) {
                      setEditing(undefined);
                      setRemoving(null);
                    }
                  });
                }}
              />
              <SettingsButton
                label="Add server"
                variant="primary"
                disabled={remoteOffline || state.busy || !state.loaded || editing !== undefined}
                onClick={() => setEditing(null)}
              />
            </>
          }
        />
      </div>

      {visibleError && <SettingsError message={visibleError} onDismiss={() => setDismissedError(state.error)} />}

      {state.corrupt && (
        <SettingsGroup>
          <SettingsRow
            title="Reset saved tools"
            description="Removes every saved server and its credentials. Running agents keep their current tools."
            control={
              confirmingReset ? (
                <>
                  <SettingsButton label="Keep settings" disabled={state.busy} onClick={() => setConfirmingReset(false)} />
                  <SettingsButton
                    label="Confirm reset"
                    variant="danger"
                    busy={state.busy}
                    onClick={() => {
                      setDismissedError(null);
                      void state.reset().then((cleared) => {
                        if (cleared) setConfirmingReset(false);
                      });
                    }}
                  />
                </>
              ) : (
                <SettingsButton label="Reset saved tools" variant="danger" onClick={() => setConfirmingReset(true)} />
              )
            }
          />
        </SettingsGroup>
      )}

      {editing !== undefined && (
        <McpServerForm
          key={`${hostId}:${editing?.id ?? 'new'}`}
          server={editing}
          busy={state.busy}
          onCancel={() => setEditing(undefined)}
          onSave={async (input) => {
            setDismissedError(null);
            const saved = await state.save(input);
            if (saved) setEditing(undefined);
            return saved;
          }}
        />
      )}

      {state.loaded && state.servers.length === 0 && editing === undefined && !remoteOffline && (
        <SettingsGroup>
          <SettingsEmpty
            title="No tool servers yet"
            description="Choose Add server and follow the setup instructions from the service you want to use."
          />
        </SettingsGroup>
      )}

      {state.servers.map((server) => (
        <SettingsGroup
          key={server.id}
          title={server.name}
          note={`${server.enabled ? 'Enabled' : 'Off'} - ${serverAgentLabel(server.harnessId)}`}
        >
          <SettingsRow
            title={<span className="break-all">{server.type === 'http' ? server.url : server.command}</span>}
            description={server.type === 'http' ? 'Web address' : 'Local command'}
            control={
              <>
                <SettingsButton
                  label={server.enabled ? 'Turn off' : 'Turn on'}
                  disabled={state.busy || editing !== undefined}
                  onClick={() => {
                    setDismissedError(null);
                    void state.save({ ...inputFromServer(server), enabled: !server.enabled });
                  }}
                />
                <SettingsButton
                  label="Edit"
                  disabled={state.busy || editing !== undefined}
                  onClick={() => {
                    setRemoving(null);
                    setEditing(server);
                  }}
                />
                <SettingsButton
                  label="Remove"
                  disabled={state.busy || editing !== undefined}
                  variant="danger"
                  onClick={() => setRemoving(server.id)}
                />
              </>
            }
          />
          {removing === server.id && (
            <SettingsRow
              title="Remove this server?"
              description="This also removes its saved credentials. Running agents keep their current tools."
              control={
                <>
                  <SettingsButton label="Keep server" disabled={state.busy} onClick={() => setRemoving(null)} />
                  <SettingsButton
                    label="Remove server"
                    variant="danger"
                    busy={state.busy}
                    onClick={() => {
                      setDismissedError(null);
                      void state.remove(server.id).then((removed) => {
                        if (removed) setRemoving(null);
                      });
                    }}
                  />
                </>
              }
            />
          )}
        </SettingsGroup>
      ))}
    </>
  );
}
