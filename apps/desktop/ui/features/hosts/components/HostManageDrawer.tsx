import { Icon } from '@astryxdesign/core/Icon';
import { Switch } from '@astryxdesign/core/Switch';
import { useEffect, useState } from 'react';
import { SideDrawer } from '../../../components/SideDrawer.js';
import { LaptopGlyph, XGlyph } from '../../../components/icons/index.js';
import type { SshHostSummary } from '../../../entities/ssh-host/public.js';
import { disconnectSshHost, updateSshHost } from '../../../platform/tauri/hosts.js';
import {
  SettingsButton,
  SettingsError,
  SettingsField,
  SettingsGroup,
  SettingsHeader,
  SettingsInput,
  SettingsRow,
  SettingsStatus,
  SettingsTokenList,
} from '../../settings/primitives/public.js';
import { hostCapabilityTokens, hostStatePresentation } from '../model/presentation.js';
import { formatSshEndpoint, hostActionErrorMessage } from '../model/validation.js';

export interface HostManageDrawerProps {
  host: SshHostSummary;
  revision: number;
  onClose: () => void;
  onUpdated: () => void;
  onVerifyReconnect: (host: SshHostSummary) => void;
  onRequestRemove: (host: SshHostSummary) => void;
  onRequestForgetLocally?: (host: SshHostSummary) => void;
}

export function HostManageDrawer({
  host,
  revision,
  onClose,
  onUpdated,
  onVerifyReconnect,
  onRequestRemove,
  onRequestForgetLocally,
}: HostManageDrawerProps): React.JSX.Element {
  const [label, setLabel] = useState(host.label);
  const [savingName, setSavingName] = useState(false);
  const [savingDisplay, setSavingDisplay] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLabel(host.label);
  }, [host.id, host.label]);

  const status = hostStatePresentation(host.state);
  const endpoint = formatSshEndpoint(host.username, host.hostname, host.port);
  const trimmedLabel = label.trim();
  const nameChanged = Boolean(trimmedLabel) && trimmedLabel !== host.label;
  const connected = host.state === 'connected';
  const revoking = host.state === 'revoking';
  const consentConfirmed = host.capabilities?.computerUseConsentConfirmed === true;
  const optedIn = consentConfirmed && host.capabilities?.computerUseOptIn === true;
  const revokePending = host.pendingConsentRevoke === true;
  const consentDescription = revokePending
    ? 'Revocation pending. Exec will turn off access when it can reach the runner.'
    : !consentConfirmed
      ? 'Computer use consent has not been confirmed by the runner.'
      : !connected
        ? 'Showing the last confirmed setting. You can revoke access while the host is offline.'
        : 'Allow agents to control an isolated private Linux display on this host.';

  const handleSaveName = async (): Promise<void> => {
    if (!nameChanged || savingName) return;
    setSavingName(true);
    setError(null);
    try {
      await updateSshHost({ hostId: host.id, expectedRevision: revision, label: trimmedLabel });
      onUpdated();
    } catch (failure) {
      setError(hostActionErrorMessage(failure, 'Could not rename this SSH host. Try again.'));
    } finally {
      setSavingName(false);
    }
  };

  const handleComputerUseToggle = async (enabled: boolean): Promise<void> => {
    if (savingDisplay) return;
    setSavingDisplay(true);
    setError(null);
    try {
      await updateSshHost({
        hostId: host.id,
        expectedRevision: revision,
        computerUseOptIn: enabled,
      });
      onUpdated();
    } catch (failure) {
      setError(hostActionErrorMessage(failure, 'Could not update Linux computer use settings.'));
    } finally {
      setSavingDisplay(false);
    }
  };

  const handleDisconnect = async (closeDrawer: () => void): Promise<void> => {
    if (disconnecting) return;
    setDisconnecting(true);
    setError(null);
    try {
      await disconnectSshHost(host.id);
      onUpdated();
      closeDrawer();
    } catch (failure) {
      setError(hostActionErrorMessage(failure, 'Could not disconnect from this SSH host.'));
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <SideDrawer
      label={`Manage ${host.label}`}
      maxWidth={520}
      initialFocus="input"
      onClose={onClose}
    >
      {(close) => (
        <div className="relative flex min-h-full flex-col px-6 py-6">
          <button
            type="button"
            aria-label="Close host settings"
            onClick={close}
            className="absolute right-3 top-3 z-10 flex size-7 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon icon={XGlyph} size="xsm" color="inherit" />
          </button>

          <div className="pr-8">
            <SettingsHeader
              title={host.label || endpoint}
              description={endpoint}
              icon={LaptopGlyph}
              actions={<SettingsStatus label={status.label} tone={status.tone} />}
            />
          </div>

          {error && <SettingsError title="Host settings" message={error} onDismiss={() => setError(null)} />}

          <SettingsGroup title="Host details">
            <SettingsField id="manage-host-label" label="Display name">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <SettingsInput
                    id="manage-host-label"
                    value={label}
                    onChange={setLabel}
                    disabled={savingName}
                  />
                </div>
                <SettingsButton
                  label="Save name"
                  variant="primary"
                  busy={savingName}
                  disabled={!nameChanged || revoking}
                  onClick={() => void handleSaveName()}
                />
              </div>
            </SettingsField>
            <SettingsRow
              title="SSH endpoint"
              description={endpoint}
              hint={
                host.fingerprint
                  ? `${host.fingerprintAlgorithm ?? 'Host key'}: ${host.fingerprint}`
                  : undefined
              }
            />
          </SettingsGroup>

          <SettingsGroup title="Capabilities">
            <SettingsTokenList items={hostCapabilityTokens(host)} />
            <SettingsRow
              title="Linux computer use"
              description={consentDescription}
              control={
                <Switch
                  label="Linux computer use"
                  isLabelHidden
                  size="sm"
                  value={optedIn}
                  isLoading={savingDisplay}
                  isDisabled={revoking || savingDisplay || revokePending || (!connected && !optedIn)}
                  onChange={(enabled) => void handleComputerUseToggle(enabled)}
                />
              }
            />
            {!revoking && ((revokePending && connected) || (!revokePending && !consentConfirmed)) && (
              <SettingsRow
                title={revokePending ? 'Pending revocation' : 'Revoke unconfirmed access'}
                control={
                  <SettingsButton
                    label={revokePending ? 'Retry revocation' : 'Revoke access'}
                    variant="secondary"
                    busy={savingDisplay}
                    onClick={() => void handleComputerUseToggle(false)}
                  />
                }
              />
            )}
          </SettingsGroup>

          <SettingsGroup title="Connection and access">
            {revoking ? null : status.online ? (
              <SettingsRow
                title="Disconnect"
                description="Ends the desktop connection on this Mac. Active runs and scheduled Loops continue on the host."
                control={
                  <SettingsButton
                    label="Disconnect"
                    busy={disconnecting}
                    onClick={() => void handleDisconnect(close)}
                  />
                }
              />
            ) : (
              <SettingsRow
                title="Reconnect"
                description="Verify host identity and restore the connection from this Mac."
                control={
                  <SettingsButton
                    label="Reconnect"
                    variant="primary"
                    onClick={() => onVerifyReconnect(host)}
                  />
                }
              />
            )}
            <SettingsRow
              title={revoking ? 'Pending revocation' : 'Remove host'}
              description={revoking
                ? 'Exec will remove this host from the list after its runner access is revoked.'
                : 'Revoke its runner access and remove it from Exec. Remote checkouts, memory, and run history are kept.'}
              control={
                <SettingsButton
                  label={revoking ? 'Retry revocation' : 'Remove host'}
                  variant="danger"
                  onClick={() => onRequestRemove(host)}
                />
              }
            />
            {!connected && host.enrollmentId && onRequestForgetLocally && (
              <SettingsRow
                title="Forget locally"
                description="Remove the saved host from this Mac while the runner keeps its current access."
                control={<SettingsButton label="Forget locally anyway" onClick={() => onRequestForgetLocally(host)} />}
              />
            )}
          </SettingsGroup>

          <div className="mt-6 flex justify-end">
            <SettingsButton label="Done" onClick={close} />
          </div>
        </div>
      )}
    </SideDrawer>
  );
}
