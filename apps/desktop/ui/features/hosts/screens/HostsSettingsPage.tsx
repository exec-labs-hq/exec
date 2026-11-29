import { useState } from 'react';
import { LaptopGlyph } from '../../../components/icons/index.js';
import { useSshHosts, type SshHostSummary } from '../../../entities/ssh-host/public.js';
import { metrics } from '../../../platform/metrics/index.js';
import { connectSshHost, probeSshHost } from '../../../platform/tauri/hosts.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsStatus,
} from '../../settings/primitives/public.js';
import { ConnectSshHostModal } from '../components/ConnectSshHostModal.js';
import { HostManageDrawer } from '../components/HostManageDrawer.js';
import { HostRemoveDialog } from '../components/HostRemoveDialog.js';
import { hostCapabilityTokens, hostStatePresentation } from '../model/presentation.js';
import { formatSshEndpoint, hostActionErrorMessage, isRunnerIdentityMismatch } from '../model/validation.js';

export function HostsSettingsPage(): React.JSX.Element {
  const { localHostname, hosts, revision, refresh, hostById } = useSshHosts();
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectInitialHost, setConnectInitialHost] = useState<SshHostSummary | null>(null);
  const [managingHostId, setManagingHostId] = useState<string | null>(null);
  const [removal, setRemoval] = useState<{ host: SshHostSummary; forgetLocally: boolean } | null>(null);
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const managingHost = hostById(managingHostId);

  const openConnectModal = (initial: SshHostSummary | null = null): void => {
    setConnectInitialHost(initial);
    setConnectOpen(true);
  };

  const handleReconnect = async (host: SshHostSummary): Promise<void> => {
    if (host.state === 'revoking') return;
    if (
      host.state === 'fingerprint_changed'
      || host.state === 'unverified'
      || host.state === 'runner_revoked'
      || host.state === 'runner_identity_changed'
      || !host.fingerprint
    ) {
      openConnectModal(host);
      return;
    }
    setReconnectingId(host.id);
    setError(null);
    try {
      const probe = await probeSshHost({
        hostname: host.hostname,
        username: host.username,
        port: host.port,
        authMethod: host.authMethod,
        identityFile: host.identityFile,
        sshConfigAlias: host.sshConfigAlias,
      });
      if (probe.knownHostStatus === 'changed' || probe.fingerprint !== host.fingerprint) {
        openConnectModal(host);
        return;
      }
      await connectSshHost({
        hostId: host.id,
        label: host.label,
        hostname: host.hostname,
        username: host.username,
        port: host.port,
        authMethod: host.authMethod,
        identityFile: host.identityFile,
        sshConfigAlias: host.sshConfigAlias,
        expectedFingerprint: probe.fingerprint,
      });
      metrics.inc('exec_ssh_connections_total', { outcome: 'reconnected' });
      await refresh();
    } catch (failure) {
      if (isRunnerIdentityMismatch(failure)) {
        openConnectModal(host);
        return;
      }
      metrics.inc('exec_ssh_connections_total', { outcome: 'failed' });
      setError(hostActionErrorMessage(failure, `Could not reconnect to ${host.label}. Try again.`));
    } finally {
      setReconnectingId(null);
    }
  };

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="Hosts"
        description="Run projects, chats, and scheduled Loops on this Mac or your own Linux SSH servers."
        icon={LaptopGlyph}
        actions={
          <SettingsButton
            variant="primary"
            label="Connect SSH host"
            onClick={() => openConnectModal(null)}
          />
        }
      />

      {error && <SettingsError title="Hosts" message={error} onDismiss={() => setError(null)} />}

      <SettingsGroup title="This Mac">
        <SettingsRow
          title={localHostname || 'This Mac'}
          description="Runs local checkouts, interactive sessions, and desktop tools on this Mac."
          control={<SettingsStatus label="Ready" tone="success" />}
        />
      </SettingsGroup>

      <SettingsGroup title="SSH hosts">
        {hosts.length === 0 ? (
          <SettingsEmpty
            title="No SSH hosts connected"
            description="Connect a Linux server or VM over SSH to open remote repositories, run chats, and schedule Loops."
          />
        ) : (
          hosts.map((host) => {
            const status = hostStatePresentation(host.state);
            const endpoint = formatSshEndpoint(host.username, host.hostname, host.port);
            const capabilities = hostCapabilityTokens(host).join(' - ');
            return (
              <SettingsRow
                key={host.id}
                title={host.label || endpoint}
                description={`${endpoint} - ${capabilities}`}
                hint={!status.online && host.statusMessage ? host.statusMessage : undefined}
                control={
                  <>
                    <SettingsStatus label={status.label} tone={status.tone} />
                    {!status.online && host.state !== 'revoking' && (
                      <SettingsButton
                        label={host.state === 'unverified' ? 'Connect' : 'Reconnect'}
                        busy={reconnectingId === host.id}
                        busyLabel="Reconnecting"
                        onClick={() => void handleReconnect(host)}
                      />
                    )}
                    <SettingsButton
                      label="Manage"
                      onClick={() => setManagingHostId(host.id)}
                    />
                  </>
                }
              />
            );
          })
        )}
      </SettingsGroup>

      <ConnectSshHostModal
        open={connectOpen}
        initialHost={connectInitialHost}
        onClose={() => {
          setConnectOpen(false);
          setConnectInitialHost(null);
        }}
        onConnected={() => void refresh()}
      />

      {managingHost && (
        <HostManageDrawer
          host={managingHost}
          revision={revision}
          onClose={() => setManagingHostId(null)}
          onUpdated={() => void refresh()}
          onVerifyReconnect={(target) => {
            setManagingHostId(null);
            openConnectModal(target);
          }}
          onRequestRemove={(host) => setRemoval({ host, forgetLocally: false })}
          onRequestForgetLocally={(host) => setRemoval({ host, forgetLocally: true })}
        />
      )}

      <HostRemoveDialog
        host={removal?.host ?? null}
        forgetLocally={removal?.forgetLocally}
        onClose={() => setRemoval(null)}
        onComplete={() => {
          setRemoval(null);
          setManagingHostId(null);
          void refresh();
        }}
      />
    </>
  );
}
