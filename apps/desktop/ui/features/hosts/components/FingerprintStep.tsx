import type { SshHostProbeResult } from '../../../entities/ssh-host/public.js';
import { SettingsStatus } from '../../settings/primitives/public.js';
import { formatSshEndpoint } from '../model/validation.js';

export interface FingerprintStepProps {
  label: string;
  probe: SshHostProbeResult;
  acceptChangedKey: boolean;
  busy: boolean;
  onAcceptChangedKeyChange: (accepted: boolean) => void;
}

export function FingerprintStep({
  label,
  probe,
  acceptChangedKey,
  busy,
  onAcceptChangedKeyChange,
}: FingerprintStepProps): React.JSX.Element {
  const endpoint = formatSshEndpoint(
    probe.username,
    probe.resolvedHostname || probe.hostname,
    probe.port,
  );

  const statusMeta =
    probe.knownHostStatus === 'known'
      ? { label: 'Known host', tone: 'success' as const }
      : probe.knownHostStatus === 'changed'
        ? { label: 'Host key changed', tone: 'danger' as const }
        : { label: 'First connection', tone: 'attention' as const };

  return (
    <div className="space-y-3">
      <div className="rounded-card border border-border bg-card/60 p-3.5 shadow-inset-hairline space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="type-caption font-medium text-foreground">{label}</p>
            <p className="mt-0.5 font-mono type-hint normal-case tracking-normal text-muted-foreground">
              {endpoint}
            </p>
          </div>
          <SettingsStatus label={statusMeta.label} tone={statusMeta.tone} />
        </div>

        <div>
          <p className="type-hint normal-case tracking-normal text-muted-foreground">
            Server fingerprint ({probe.algorithm})
          </p>
          <div className="mt-1 rounded-sm border border-border bg-muted/50 px-2.5 py-2 font-mono type-caption break-all text-foreground">
            {probe.fingerprint}
          </div>
        </div>

        {probe.knownHostStatus === 'known' && (
          <p className="type-hint normal-case tracking-normal text-muted-foreground">
            Matches the saved SSH host key on this Mac.
          </p>
        )}

        {probe.knownHostStatus === 'unknown' && (
          <p className="type-hint normal-case tracking-normal text-muted-foreground">
            Compare this fingerprint with your server or VM console before connecting for the first time.
          </p>
        )}
      </div>

      {probe.knownHostStatus === 'changed' && (
        <div className="rounded-card border border-danger/30 bg-danger/10 p-3.5 space-y-2">
          <p className="type-caption font-medium text-danger">
            Host key changed from the previously trusted key
          </p>
          <p className="type-hint normal-case tracking-normal text-foreground">
            This server presented a different SSH key than before. Only continue if you recently rebuilt or rotated keys on this machine.
          </p>
          {probe.previousFingerprint && (
            <p className="font-mono type-hint normal-case tracking-normal break-all text-muted-foreground">
              Previous key: {probe.previousFingerprint}
            </p>
          )}
          <label className="mt-1 flex cursor-pointer items-start gap-2 pt-1 type-caption text-foreground">
            <input
              type="checkbox"
              checked={acceptChangedKey}
              disabled={busy}
              onChange={(event) => onAcceptChangedKeyChange(event.target.checked)}
              className="mt-0.5 rounded-compact-control border-border text-primary focus:ring-ring"
            />
            <span>I verified the new fingerprint and want to replace the saved host key.</span>
          </label>
        </div>
      )}

      <div className="rounded-card border border-border bg-muted/35 px-3.5 py-2.5">
        <p className="type-hint normal-case tracking-normal text-muted-foreground">
          Connecting checks Linux runtime requirements, installs or updates your user-space Exec runner in your home directory, and registers this host with your account.
        </p>
      </div>
    </div>
  );
}
