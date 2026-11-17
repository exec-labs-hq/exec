import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type {
  HarnessConnectionCheck,
  HarnessConnectionStatus,
} from '../../../../platform/tauri/harness/configuration.js';
import {
  SettingsButton,
  SettingsStatus,
  type SettingsStatusTone,
} from '../../primitives/public.js';
import type { ManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';

interface ManagedAgentConnectionCardProps {
  agent: HarnessInventoryItem;
  state: ManagedAgentSettings;
}

function statusPill(check: HarnessConnectionCheck): { label: string; tone: SettingsStatusTone } {
  switch (check.status) {
    case 'ready':
      return { label: 'Verified', tone: 'success' };
    case 'billing_required':
      return { label: 'Billing issue', tone: 'danger' };
    case 'sign_in_required':
      return { label: 'Sign-in required', tone: 'attention' };
    case 'quota_exceeded':
      return { label: 'Usage limit', tone: 'attention' };
    case 'not_installed':
      return { label: 'Not installed', tone: 'neutral' };
    case 'configuration_error':
      return { label: 'Needs setup', tone: 'attention' };
    case 'unavailable':
      return { label: 'Unavailable', tone: 'danger' };
  }
}

function formatLatency(latencyMs: number): string {
  if (latencyMs < 1000) return `${Math.max(1, Math.round(latencyMs))} ms`;
  return `${(latencyMs / 1000).toFixed(1)} s`;
}

function borderClassForStatus(status: HarnessConnectionStatus): string {
  if (status === 'ready') return 'border-border bg-muted';
  return 'border-border-strong bg-card shadow-panel';
}

/**
 * Live connection ping progress, human-readable verification result, and
 * one-click sign-in / API-key recovery right inside Settings > Agents.
 */
export function ManagedAgentConnectionCard({
  agent,
  state,
}: ManagedAgentConnectionCardProps): React.JSX.Element | null {
  const check = state.connectionChecks[agent.harnessId] ?? null;
  const isSigningIn = state.signingInHarness === agent.harnessId;
  const signInTarget = agent.configuration.find((target) => target.kind === 'sign_in') ?? null;
  const apiKeyTarget = agent.configuration.find((target) => target.kind === 'api_key') ?? null;

  if (state.verifying) {
    return (
      <section
        aria-live="polite"
        className="mt-3 rounded-card border border-border bg-muted px-3.5 py-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="type-caption font-medium text-foreground">
            {state.savingEnablement
              ? `Verifying ${agent.displayName} before enabling...`
              : `Sending test request to ${agent.displayName}...`}
          </span>
          <SettingsStatus label="Checking" tone="neutral" />
        </div>
        <p className="mt-1 text-[12.5px] text-muted-foreground">
          Checking sign-in, plan and billing access, and live model response.
        </p>
        <div className="mt-2.5 h-[3px] w-full overflow-hidden rounded-pill bg-accent">
          <div className="h-full w-2/5 animate-pulse rounded-pill bg-primary transition-all duration-(--duration-medium)" />
        </div>
      </section>
    );
  }

  if (isSigningIn) {
    return (
      <section
        aria-live="polite"
        className="mt-3 rounded-card border border-border-strong bg-card px-3.5 py-3 shadow-panel"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="type-caption font-medium text-foreground">
            Finish signing in to {agent.displayName}
          </span>
          <SettingsStatus label="Awaiting sign-in" tone="attention" />
        </div>
        <p className="mt-1 max-w-[560px] text-[12.5px] text-muted-foreground">
          Complete the login flow in your browser or Terminal window, then verify the connection here to start using {agent.displayName}.
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <SettingsButton
            label={agent.enabled ? 'Verify connection' : 'Verify & Enable'}
            variant="primary"
            onClick={() => void state.verifyConnection(!agent.enabled)}
          />
          {signInTarget && (
            <SettingsButton
              label="Open sign-in again"
              variant="secondary"
              busy={state.savingTarget === signInTarget.id}
              busyLabel="Opening"
              onClick={() => void state.startSignIn(signInTarget.id)}
            />
          )}
          <SettingsButton
            label="Cancel"
            variant="quiet"
            onClick={state.dismissSignIn}
          />
        </div>
      </section>
    );
  }

  if (!check) return null;

  const pill = statusPill(check);
  const showSignInAction =
    (check.suggestedAction === 'sign_in' ||
      check.status === 'configuration_error' ||
      check.status === 'sign_in_required');
  const showApiKeyAction =
    !check.ok &&
    apiKeyTarget !== null &&
    (check.suggestedAction === 'api_key' || check.status === 'sign_in_required');
  const showInstallAction =
    !check.ok && check.status === 'not_installed' && Boolean(agent.installationUrl);

  return (
    <section
      aria-live="polite"
      className={`mt-3 rounded-card border px-3.5 py-3 transition-colors duration-(--duration-medium) ${borderClassForStatus(check.status)}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="type-caption font-medium text-foreground">{check.headline}</span>
        <div className="flex items-center gap-2">
          {check.ok && check.latencyMs > 0 && (
            <span className="type-hint normal-case tracking-normal text-muted-foreground">
              {check.modelUsed ? `${check.modelUsed} - ` : ''}
              {formatLatency(check.latencyMs)}
            </span>
          )}
          <SettingsStatus label={pill.label} tone={pill.tone} />
        </div>
      </div>
      <p className="mt-1 max-w-[560px] text-[12.5px] text-muted-foreground">{check.message}</p>
      {!check.ok && agent.enabled && (
        <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
          This agent is still enabled in your preferences. Fix the connection and test again, or disable it above.
        </p>
      )}
      {!check.ok && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {showSignInAction && signInTarget && (
            <SettingsButton
              label="Sign in"
              variant="primary"
              busy={state.savingTarget === signInTarget.id}
              busyLabel="Opening"
              onClick={() => void state.startSignIn(signInTarget.id)}
            />
          )}
          {showApiKeyAction && apiKeyTarget && (
            <SettingsButton
              label={apiKeyTarget.satisfied ? 'Update API key' : 'Add API key'}
              variant={showSignInAction ? 'secondary' : 'primary'}
              onClick={() => state.toggleApiKey(apiKeyTarget.id)}
            />
          )}
          {showInstallAction && (
            <SettingsButton
              label="Install"
              variant="primary"
              busy={state.startingInstall}
              busyLabel="Opening Terminal"
              disabled={state.installingHarness === agent.harnessId}
              onClick={() => void state.installAgent()}
            />
          )}
          <SettingsButton
            label="Try again"
            variant={showSignInAction || showApiKeyAction || showInstallAction ? 'secondary' : 'primary'}
            onClick={() => void state.verifyConnection(!agent.enabled)}
          />
        </div>
      )}
    </section>
  );
}
