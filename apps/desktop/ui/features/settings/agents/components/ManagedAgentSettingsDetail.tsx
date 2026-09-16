import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';
import { HarnessIcon } from '../../../agents/public.js';
import { BackGlyph } from '../../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsStatus,
  SettingsTokenList,
} from '../../primitives/public.js';
import { capabilitySummary, readinessLabel, readinessTone, versionLine } from '../model/catalog.js';
import type { ManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';
import { ManagedAgentConfiguration } from './ManagedAgentConfiguration.js';

interface ManagedAgentSettingsDetailProps {
  agent: HarnessInventoryItem;
  state: ManagedAgentSettings;
}

/** Detail view for the selected managed coding agent. */
export function ManagedAgentSettingsDetail({ agent, state }: ManagedAgentSettingsDetailProps): React.JSX.Element {
  return (
    <>
      <SettingsButton label="All agents" icon={BackGlyph} variant="quiet" onClick={() => state.selectAgent(null)} />
      <div className="mt-3">
        <SettingsHeader
          id="agents-heading"
          title={agent.displayName}
          description={versionLine(agent)}
          leading={<HarnessIcon harnessId={agent.harnessId} label="" size="md" />}
          actions={(
            <>
              {!agent.detected && agent.installationUrl && (
                <SettingsButton label="Install" onClick={() => { if (agent.installationUrl) void openExternalUrl(agent.installationUrl); }} />
              )}
              {(agent.detected || agent.enabled === true) && (
                <SettingsButton
                  label={agent.enabled ? 'Disable' : 'Enable'}
                  busy={state.savingEnablement}
                  busyLabel="Saving"
                  disabled={!agent.enabled && agent.readiness !== 'ready'}
                  variant={agent.enabled ? 'secondary' : 'primary'}
                  onClick={() => void state.updateEnablement(agent.enabled !== true)}
                />
              )}
              <SettingsStatus label={readinessLabel(agent)} tone={readinessTone(agent)} />
            </>
          )}
        />
      </div>
      {state.error && <SettingsError message={state.error} />}
      {agent.readinessDetail && <p className="mt-3 type-hint normal-case tracking-normal text-muted-foreground">{agent.readinessDetail}</p>}
      <ManagedAgentConfiguration agent={agent} state={state} />
      {agent.tier === 'B' && (
        <SettingsGroup title="Compatibility" labelledBy="agent-compatibility-heading">
          <SettingsRow title="Compatibility mode" description={`Exec exposes only the controls it can safely support. Native settings and unsupported controls remain with ${agent.displayName}.`} />
        </SettingsGroup>
      )}
      <SettingsGroup title="Supported in Exec" labelledBy="agent-capabilities-heading">
        <SettingsTokenList items={capabilitySummary(agent)} />
      </SettingsGroup>
    </>
  );
}
