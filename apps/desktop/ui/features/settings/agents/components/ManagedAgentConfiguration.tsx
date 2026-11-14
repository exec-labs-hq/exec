import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
  SettingsStatus,
} from '../../primitives/public.js';
import { targetAction, targetState } from '../model/catalog.js';
import type { ManagedAgentSettings } from '../hooks/useManagedAgentSettings.js';

interface ManagedAgentConfigurationProps {
  agent: HarnessInventoryItem;
  state: ManagedAgentSettings;
}

/** Configuration targets and their exact pending, reset, and error actions. */
export function ManagedAgentConfiguration({ agent, state }: ManagedAgentConfigurationProps): React.JSX.Element {
  const {
    apiKey,
    editingApiKey,
    editingExecutable,
    executablePath,
    openConfiguration,
    saveApiKey,
    saveExecutable,
    savingTarget,
    setApiKey,
    setExecutablePath,
    startSignIn,
    toggleApiKey,
    toggleExecutable,
  } = state;
  return (
    <SettingsGroup title="Configuration" note={`Set up in ${agent.displayName}`} labelledBy="agent-configuration-heading">
      {agent.configuration.length === 0 ? (
        <SettingsEmpty title="Nothing to configure" description={`${agent.displayName} manages its own settings.`} />
      ) : agent.configuration.map((target) => (
        <SettingsRow
          key={target.id}
          title={target.title}
          description={target.description ?? null}
          hint={target.detail ?? null}
          control={(
            <>
              <SettingsStatus label={targetState(target)} tone={target.satisfied ? 'success' : 'neutral'} />
              {target.kind === 'file' ? (
                <SettingsButton label={targetAction(target)} busy={savingTarget === target.id} busyLabel="Opening" onClick={() => void openConfiguration(target.id)} />
              ) : target.kind === 'executable_path' ? (
                <SettingsButton label={targetAction(target)} disabled={savingTarget === target.id} onClick={() => toggleExecutable(target.id)} />
              ) : target.kind === 'api_key' ? (
                <SettingsButton label={target.satisfied ? 'Manage' : targetAction(target)} disabled={savingTarget === target.id} onClick={() => toggleApiKey(target.id)} />
              ) : target.kind === 'sign_in' ? (
                <SettingsButton
                  label={target.satisfied ? 'Sign in again' : targetAction(target)}
                  variant={target.satisfied ? 'secondary' : 'primary'}
                  busy={savingTarget === target.id}
                  busyLabel="Opening"
                  onClick={() => void startSignIn(target.id)}
                />
              ) : (
                <span className="type-hint normal-case tracking-normal text-muted-foreground">Set up in the agent</span>
              )}
            </>
          )}
        >
          {target.kind === 'executable_path' && editingExecutable === target.id && (
            <div className="flex items-center gap-1.5">
              <label className="sr-only" htmlFor={`agent-executable-${target.id}`}>Executable path</label>
              <SettingsInput id={`agent-executable-${target.id}`} value={executablePath} onChange={setExecutablePath} placeholder="/absolute/path/to/agent" mono />
              <SettingsButton label="Save" variant="primary" busy={savingTarget === target.id} busyLabel="Saving" onClick={() => void saveExecutable(target.id)} />
              <SettingsButton label="Use system path" variant="quiet" disabled={savingTarget === target.id} onClick={() => void saveExecutable(target.id, true)} />
            </div>
          )}
          {target.kind === 'api_key' && editingApiKey === target.id && (
            <div className="flex items-center gap-1.5">
              <label className="sr-only" htmlFor={`agent-api-key-${target.id}`}>API key</label>
              <SettingsInput id={`agent-api-key-${target.id}`} type="password" value={apiKey} onChange={setApiKey} placeholder="Paste API key" autoComplete="off" mono />
              <SettingsButton label="Save" variant="primary" busy={savingTarget === target.id} busyLabel="Saving" onClick={() => void saveApiKey(target.id)} />
              {target.satisfied && <SettingsButton label="Remove" variant="danger" disabled={savingTarget === target.id} onClick={() => void saveApiKey(target.id, true)} />}
            </div>
          )}
        </SettingsRow>
      ))}
    </SettingsGroup>
  );
}
