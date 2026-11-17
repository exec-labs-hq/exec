import { SettingsButton, SettingsStatus } from '../../primitives/public.js';

interface AgentInstallCardProps {
  displayName: string;
  recheckInstall: () => void;
  dismissInstall: () => void;
  checking?: boolean;
  verifyBeforeEnable?: boolean;
  disabled?: boolean;
}

/** Terminal owns the install process; this card only waits for discovery. */
export function AgentInstallCard({ displayName, recheckInstall, dismissInstall, checking = false, verifyBeforeEnable = false, disabled = false }: AgentInstallCardProps): React.JSX.Element {
  return (
    <section aria-live="polite" className="mt-3 rounded-card border border-border-strong bg-card px-3.5 py-3 shadow-panel">
      <div className="flex items-center justify-between gap-2">
        <span className="type-caption font-medium text-foreground">Installing the latest {displayName}</span>
        <SettingsStatus label={checking ? 'Testing connection' : 'Waiting for installation'} tone="attention" />
      </div>
      <p className="mt-1 max-w-[560px] text-[12.5px] text-muted-foreground">
        {verifyBeforeEnable
          ? 'Follow installation in Terminal, including any setup prompts. Check again runs a live connection test and enables the agent only if the test passes.'
          : 'Follow installation in Terminal, including any setup prompts. When it finishes, come back here to check the agent, then enable it when you are ready.'}
      </p>
      <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
        Stopping these checks leaves the installation running in Terminal.
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <SettingsButton label="Check again" variant="primary" busy={checking} busyLabel="Testing connection" disabled={disabled} onClick={recheckInstall} />
        <SettingsButton label="Stop checking" variant="quiet" disabled={checking} onClick={dismissInstall} />
      </div>
    </section>
  );
}
