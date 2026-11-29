import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { useEffect, useRef, useState } from 'react';
import { Modal } from '../../../components/Modal.js';
import type { SshConfigHostEntry, SshHostProbeResult, SshHostSummary } from '../../../entities/ssh-host/public.js';
import { metrics } from '../../../platform/metrics/index.js';
import { connectSshHost, listSshConfigHosts, probeSshHost } from '../../../platform/tauri/hosts.js';
import { SettingsButton, SettingsError } from '../../settings/primitives/public.js';
import {
  createInitialSshHostDraft, hostActionErrorMessage, isRunnerIdentityMismatch, validateSshHostDraft,
  type SshHostFormDraft, type ValidatedSshHostDraft,
} from '../model/validation.js';
import { ConnectSshHostFields } from './ConnectSshHostFields.js';
import { FingerprintStep } from './FingerprintStep.js';

export interface ConnectSshHostModalProps {
  open: boolean;
  initialHost?: SshHostSummary | null;
  onClose: () => void;
  onConnected?: (host: SshHostSummary) => void;
}

function findConnectedHost(
  hosts: readonly SshHostSummary[],
  initialId: string | undefined,
  validated: ValidatedSshHostDraft,
): SshHostSummary | null {
  if (initialId) return hosts.find((item) => item.id === initialId) ?? null;

  const alias = validated.sshConfigAlias?.toLowerCase();
  if (alias) {
    return hosts.find((item) => item.sshConfigAlias?.toLowerCase() === alias) ?? null;
  }
  return hosts.find(
    (item) => !item.sshConfigAlias
      && item.hostname.toLowerCase() === validated.hostname.toLowerCase()
      && item.username === validated.username
      && item.port === validated.port,
  ) ?? null;
}

export function ConnectSshHostModal({
  open,
  initialHost = null,
  onClose,
  onConnected,
}: ConnectSshHostModalProps): React.JSX.Element | null {
  const [draft, setDraft] = useState<SshHostFormDraft>(() => createInitialSshHostDraft(initialHost));
  const [configHosts, setConfigHosts] = useState<readonly SshConfigHostEntry[]>([]);
  const [step, setStep] = useState<'form' | 'fingerprint'>('form');
  const [validated, setValidated] = useState<ValidatedSshHostDraft | null>(null);
  const [probe, setProbe] = useState<SshHostProbeResult | null>(null);
  const [acceptChangedKey, setAcceptChangedKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replacementAvailable, setReplacementAvailable] = useState(false);
  const [confirmReplacement, setConfirmReplacement] = useState(false);
  const epochRef = useRef(0);

  useEffect(() => {
    const epoch = ++epochRef.current;
    if (!open) {
      setBusy(false);
      return;
    }
    setDraft(createInitialSshHostDraft(initialHost));
    setStep('form');
    setReplacementAvailable(false);
    setConfirmReplacement(false);
    setValidated(null);
    setProbe(null);
    setAcceptChangedKey(false);
    setBusy(false);
    setError(null);
    metrics.inc('exec_ui_feature_used_total', { feature: 'hosts' });

    void listSshConfigHosts()
      .then((res) => {
        if (epoch === epochRef.current) {
          setConfigHosts(res?.entries ?? []);
        }
      })
      .catch(() => {
        if (epoch === epochRef.current) setConfigHosts([]);
      });

    const frame = window.requestAnimationFrame(() => {
      document.getElementById('ssh-host-label')?.focus();
    });
    return () => {
      epochRef.current += 1;
      window.cancelAnimationFrame(frame);
    };
  }, [open, initialHost]);

  const handleVerify = async (): Promise<void> => {
    const check = validateSshHostDraft(draft);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    const epoch = ++epochRef.current;
    setBusy(true);
    setError(null);
    try {
      const result = await probeSshHost({
        hostname: check.value.hostname,
        username: check.value.username,
        port: check.value.port,
        authMethod: check.value.authMethod,
        identityFile: check.value.identityFile,
        sshConfigAlias: check.value.sshConfigAlias,
      });
      if (epoch !== epochRef.current) return;
      setValidated(check.value);
      setProbe(result);
      setAcceptChangedKey(false);
      setReplacementAvailable(false);
      setStep('fingerprint');
    } catch (failure) {
      if (epoch !== epochRef.current) return;
      metrics.inc('exec_ssh_connections_total', { outcome: 'unreachable' });
      setError(hostActionErrorMessage(failure, 'Could not verify the SSH host. Check the address, user, and SSH keys.'));
    } finally {
      if (epoch === epochRef.current) setBusy(false);
    }
  };

  const handleConnect = async (replace = false): Promise<void> => {
    if (!validated || !probe) return;
    if (probe.knownHostStatus === 'changed' && !acceptChangedKey) {
      setError('Confirm the new host key fingerprint before connecting.');
      return;
    }
    const epoch = ++epochRef.current;
    setBusy(true);
    setError(null);
    try {
      const snapshot = await connectSshHost({
        hostId: initialHost?.id,
        label: validated.label,
        hostname: validated.hostname,
        username: validated.username,
        port: validated.port,
        authMethod: validated.authMethod,
        identityFile: validated.identityFile,
        sshConfigAlias: validated.sshConfigAlias,
        expectedFingerprint: probe.fingerprint,
        acceptFingerprintChange: probe.knownHostStatus === 'changed' ? true : undefined,
        ...(replace ? { replaceConfirmed: true } : {}),
      });
      if (epoch !== epochRef.current) return;
      metrics.inc('exec_ssh_connections_total', {
        outcome: initialHost && !replace ? 'reconnected' : 'connected',
      });
      const connected = findConnectedHost(snapshot.hosts, replace ? undefined : initialHost?.id, validated);
      if (connected) onConnected?.(connected);
      onClose();
    } catch (failure) {
      if (epoch !== epochRef.current) return;
      metrics.inc('exec_ssh_connections_total', { outcome: 'failed' });
      if (!replace && initialHost && isRunnerIdentityMismatch(failure)) {
        setReplacementAvailable(true);
      }
      setError(hostActionErrorMessage(failure, 'Could not connect and set up the remote runner. Try again.'));
    } finally {
      if (epoch === epochRef.current) setBusy(false);
    }
  };

  if (!open) return null;

  const canConnect = probe ? probe.knownHostStatus !== 'changed' || acceptChangedKey : false;

  return (
    <>
      <Modal
        open={open}
        title={initialHost ? `Reconnect ${initialHost.label}` : 'Connect SSH host'}
        subtitle={
          step === 'form'
            ? 'Connect a Linux machine over SSH to run projects, chats, and scheduled Loops.'
            : 'Verify the server identity before starting the remote runner.'
        }
        onClose={() => { if (!busy) onClose(); }}
        onSubmit={() => {
          if (step === 'form') void handleVerify();
          else if (!replacementAvailable) void handleConnect();
        }}
        busy={busy}
        purpose="form"
        width={560}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <div>
              {step === 'fingerprint' && (
                <SettingsButton label="Back" disabled={busy} onClick={() => { setError(null); setStep('form'); }} />
              )}
            </div>
            <div className="flex items-center gap-2">
              <SettingsButton label="Cancel" disabled={busy} onClick={onClose} />
              {step === 'form' ? (
                <SettingsButton label="Verify host" variant="primary" busy={busy} busyLabel="Verifying" onClick={() => void handleVerify()} />
              ) : replacementAvailable ? (
                <SettingsButton label="Replace host" variant="danger" busy={busy} onClick={() => setConfirmReplacement(true)} />
              ) : (
                <SettingsButton label="Connect host" variant="primary" busy={busy} busyLabel="Connecting" disabled={!canConnect} onClick={() => void handleConnect()} />
              )}
            </div>
          </div>
        }
      >
        {error && <SettingsError title="SSH connection" message={error} onDismiss={() => setError(null)} />}
        {step === 'form' || !probe || !validated ? (
          <ConnectSshHostFields draft={draft} configHosts={configHosts} busy={busy} onChange={setDraft} />
        ) : (
          <FingerprintStep label={validated.label} probe={probe} acceptChangedKey={acceptChangedKey} busy={busy} onAcceptChangedKeyChange={setAcceptChangedKey} />
        )}
      </Modal>
      <AlertDialog
        isOpen={confirmReplacement}
        onOpenChange={setConfirmReplacement}
        title="Replace SSH host?"
        description="Exec will revoke the old runner’s access before connecting the new runner as a separate host. Existing projects and Loops stay associated with the old host."
        actionLabel="Replace host"
        cancelLabel="Keep host"
        actionVariant="destructive"
        onAction={() => {
          setConfirmReplacement(false);
          void handleConnect(true);
        }}
      />
    </>
  );
}
