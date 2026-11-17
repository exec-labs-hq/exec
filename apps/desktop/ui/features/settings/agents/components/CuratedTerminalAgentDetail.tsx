import { useState } from 'react';

import { setTerminalAgentEnabled, setTerminalAgentExecutable, type TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';
import { agentStatusCopy } from '../../../agents/public.js';
import { revalidateTerminalAgents } from '../../../terminal/public.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
} from '../../primitives/public.js';
import { TerminalBrowserControlStatus } from './BrowserControlStatus.js';
import { useTerminalAgentInstall } from '../hooks/useTerminalAgentInstall.js';
import { AgentInstallCard } from './AgentInstallCard.js';

interface CuratedTerminalAgentDetailProps {
  agent: TerminalAgentCatalogItem;
  onChanged: () => void;
}

/** Read-only launch facts and approved configuration for a curated terminal agent. */
export function CuratedTerminalAgentDetail({ agent, onChanged }: CuratedTerminalAgentDetailProps): React.JSX.Element {
  const status = agentStatusCopy(agent.displayName, agent.readiness, agent.reason);
  const [editingPath, setEditingPath] = useState(false);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const install = useTerminalAgentInstall(agent, onChanged, setError);
  const savePath = async (clear: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await setTerminalAgentExecutable(agent.id, clear ? null : path.trim());
      setEditingPath(false);
      setPath('');
      revalidateTerminalAgents();
      onChanged();
    } catch {
      setError('That file could not be used. Choose the program and try again.');
    } finally {
      setBusy(false);
    }
  };
  const toggleEnabled = (): void => {
    setBusy(true);
    void setTerminalAgentEnabled(agent.id, !agent.enabled)
      .then(() => { revalidateTerminalAgents(); onChanged(); })
      .catch(() => setError('That change could not be saved. Try again.'))
      .finally(() => setBusy(false));
  };
  return (
    <>
      {error && <SettingsError message={error} />}
      {install.installingHarness === agent.id && !agent.terminal.found && (
        <AgentInstallCard displayName={agent.displayName} recheckInstall={install.recheckInstall} dismissInstall={install.dismissInstall} />
      )}
      <SettingsGroup labelledBy="terminal-agent-status-heading">
        <SettingsRow
          title="Enabled"
          description="Show this agent in the workspace menu."
          control={<SettingsButton label={agent.enabled ? 'On' : 'Off'} variant={agent.enabled ? 'primary' : 'secondary'} disabled={busy} onClick={toggleEnabled} />}
        />
      </SettingsGroup>
      <SettingsGroup title="Launch" labelledBy="terminal-agent-launch-heading">
        <SettingsRow title="Starts as" hint={agent.terminal.startsAs} />
        <SettingsRow title="Working directory" hint="Active repository" />
      </SettingsGroup>
      <TerminalBrowserControlStatus harnessId={agent.id} />
      <SettingsGroup title="Setup" labelledBy="terminal-agent-setup-heading">
        {agent.installationUrl && (
          <SettingsRow
            title="Installation"
            description={`Official ${agent.displayName} documentation.`}
            control={agent.terminal.found
              ? <SettingsButton label="Open guide" onClick={() => void install.openInstallationGuide()} />
              : <SettingsButton label="Install" busy={install.startingInstall} busyLabel="Opening Terminal" disabled={install.installingHarness === agent.id} onClick={() => void install.installAgent()} />}
          />
        )}
        <SettingsRow
          title="Executable"
          hint={agent.terminal.location ?? 'Not found on this computer'}
          control={<SettingsButton label="Choose" disabled={busy} onClick={() => { setEditingPath((value) => !value); setPath(''); }} />}
        >
          {editingPath && (
            <div className="flex items-center gap-1.5">
              <label className="sr-only" htmlFor="terminal-agent-path">Executable path</label>
              <SettingsInput id="terminal-agent-path" value={path} onChange={setPath} placeholder="/absolute/path/to/agent" mono />
              <SettingsButton label="Save" variant="primary" busy={busy} busyLabel="Saving" onClick={() => void savePath(false)} />
              <SettingsButton label="Use system path" variant="quiet" disabled={busy} onClick={() => void savePath(true)} />
            </div>
          )}
        </SettingsRow>
      </SettingsGroup>
      {status.sentence !== '' && <p className="mt-3 type-hint normal-case tracking-normal text-muted-foreground">{status.sentence}</p>}
    </>
  );
}
