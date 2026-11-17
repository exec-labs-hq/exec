import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { HarnessIcon } from '../../../agents/public.js';
import { BackGlyph } from '../../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsStatus,
} from '../../primitives/public.js';
import { readinessLabel, readinessTone, versionLine } from '../model/catalog.js';
import type { ManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';
import { ManagedAgentConfiguration } from './ManagedAgentConfiguration.js';
import { ManagedAgentConnectionCard } from './ManagedAgentConnectionCard.js';
import { ManagedAgentInstallCard } from './ManagedAgentInstallCard.js';
import { ManagedBrowserControlStatus } from './BrowserControlStatus.js';

interface ManagedAgentSettingsDetailProps {
  agent: HarnessInventoryItem;
  state: ManagedAgentSettings;
}

/** Detail view for the selected managed coding agent, with live ping and sign-in verification. */
export function ManagedAgentSettingsDetail({
  agent,
  state,
}: ManagedAgentSettingsDetailProps): React.JSX.Element {
  const latestCheck = state.connectionChecks[agent.harnessId];
  const effectiveLabel =
    latestCheck && !latestCheck.ok
      ? latestCheck.status === 'billing_required'
        ? 'Billing issue'
        : latestCheck.status === 'sign_in_required'
          ? 'Needs sign-in'
          : 'Needs attention'
      : readinessLabel(agent);
  const effectiveTone =
    latestCheck && !latestCheck.ok
      ? latestCheck.status === 'billing_required'
        ? 'danger'
        : 'attention'
      : readinessTone(agent);

  return (
    <>
      <SettingsButton
        label="All agents"
        icon={BackGlyph}
        variant="quiet"
        onClick={() => state.selectAgent(null)}
      />
      <div className="mt-3">
        <SettingsHeader
          id="agents-heading"
          title={agent.displayName}
          description={versionLine(agent)}
          leading={<HarnessIcon harnessId={agent.harnessId} label="" size="md" />}
          actions={(
            <>
              {!agent.detected && agent.installationUrl && (
                <SettingsButton
                  label="Install"
                  busy={state.startingInstall}
                  busyLabel="Opening Terminal"
                  disabled={state.installingHarness === agent.harnessId}
                  onClick={() => void state.installAgent()}
                />
              )}
              {agent.detected && (
                <SettingsButton
                  label="Test connection"
                  variant="secondary"
                  busy={state.verifying && !state.savingEnablement}
                  busyLabel="Testing"
                  disabled={state.verifying || state.savingEnablement || state.savingTarget !== null}
                  onClick={() => void state.verifyConnection(false)}
                />
              )}
              {(agent.detected || agent.enabled === true) && (
                <SettingsButton
                  label={agent.enabled ? 'Disable' : 'Enable'}
                  busy={state.savingEnablement}
                  busyLabel={agent.enabled ? 'Saving' : 'Verifying'}
                  disabled={(state.verifying && !state.savingEnablement) || state.savingTarget !== null}
                  variant={agent.enabled ? 'secondary' : 'primary'}
                  onClick={() => void state.updateEnablement(agent.enabled !== true)}
                />
              )}
              <SettingsStatus label={effectiveLabel} tone={effectiveTone} />
            </>
          )}
        />
      </div>
      {state.error && <SettingsError message={state.error} />}
      <ManagedAgentInstallCard agent={agent} state={state} />
      <ManagedAgentConnectionCard agent={agent} state={state} />
      {!latestCheck && agent.readinessDetail && (
        <p className="mt-3 type-hint normal-case tracking-normal text-muted-foreground">
          {agent.readinessDetail}
        </p>
      )}
      <ManagedAgentConfiguration agent={agent} state={state} />
      <ManagedBrowserControlStatus harnessId={agent.harnessId} />
      {agent.tier === 'B' && (
        <SettingsGroup title="Compatibility" labelledBy="agent-compatibility-heading">
          <SettingsRow
            title="Compatibility mode"
            description={`Exec exposes only the controls it can safely support. Native settings and unsupported controls remain with ${agent.displayName}.`}
          />
        </SettingsGroup>
      )}
    </>
  );
}
