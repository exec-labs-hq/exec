import { useState } from 'react';

import { agentStatusCopy } from '../../../agents/public.js';
import {
  saveTerminalAgent,
  testTerminalAgentDraft,
} from '../../../../platform/tauri/terminal/catalog.js';
import { revalidateTerminalAgents } from '../../../terminal/public.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
} from '../../primitives/public.js';
import {
  terminalAgentNativeReason,
  toTerminalAgentDraft,
  type TerminalAgentDraftState,
} from '../model/terminal-agent.js';
import { TerminalArgumentChips } from './TerminalArgumentChips.js';

interface CustomTerminalAgentEditorProps {
  title: string;
  initial: TerminalAgentDraftState;
  agentId?: string;
  onDone: () => void;
  onCancel: () => void;
  onRemove?: () => void;
}

/** Editor for a custom terminal agent. Save verifies before native persistence. */
export function CustomTerminalAgentEditor({
  title,
  initial,
  agentId,
  onDone,
  onCancel,
  onRemove,
}: CustomTerminalAgentEditorProps): React.JSX.Element {
  const [state, setState] = useState<TerminalAgentDraftState>(initial);
  const [busy, setBusy] = useState<'saving' | 'testing' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<string | null>(null);
  const patch = (next: Partial<TerminalAgentDraftState>): void => {
    setState((current) => ({ ...current, ...next }));
    setTested(null);
    setError(null);
  };
  const complete = state.label.trim() !== '' && state.program.trim() !== '' && state.probeArgs.length > 0;
  const failureCopy = (reason: string | null | undefined): string =>
    agentStatusCopy(state.label.trim() || 'This agent', 'error', (reason ?? 'internal') as never).sentence;
  const test = async (): Promise<void> => {
    setBusy('testing');
    setError(null);
    try {
      const result = await testTerminalAgentDraft(toTerminalAgentDraft(state));
      if (result.verified) setTested(result.version ? `Configuration verified. Version ${result.version}.` : 'Configuration verified.');
      else setError(failureCopy(result.reason));
    } catch {
      setError('The check could not be run. Try again.');
    } finally {
      setBusy(null);
    }
  };
  const save = async (): Promise<void> => {
    setBusy('saving');
    setError(null);
    try {
      await saveTerminalAgent(toTerminalAgentDraft(state), agentId);
      revalidateTerminalAgents();
      onDone();
    } catch (failure) {
      setError(failureCopy(terminalAgentNativeReason(failure)));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <SettingsGroup title={title} labelledBy="terminal-agent-editor-heading">
        <SettingsRow title="Label" description="How this agent appears in Exec.">
          <SettingsInput id="terminal-agent-label" value={state.label} onChange={(value) => patch({ label: value })} placeholder="My coding agent" />
        </SettingsRow>
        <SettingsRow title="Description" description="Optional.">
          <SettingsInput id="terminal-agent-description" value={state.description} onChange={(value) => patch({ description: value })} placeholder="Internal repository assistant" />
        </SettingsRow>
        <SettingsRow title="Executable" description="The full path to the program Exec should run.">
          <SettingsInput id="terminal-agent-program" value={state.program} onChange={(value) => patch({ program: value })} placeholder="/usr/local/bin/my-agent" mono />
        </SettingsRow>
        <SettingsRow title="Arguments" description="Passed to the agent when it starts.">
          <TerminalArgumentChips label="Arguments" tokens={state.launchArgs} onChange={(launchArgs) => patch({ launchArgs })} disabled={busy !== null} helper="These are passed to the agent exactly as written. Exec does not run shell commands." />
        </SettingsRow>
        <SettingsRow title="Check arguments" description="Runs only this check. It does not open the agent.">
          <TerminalArgumentChips label="Check arguments" tokens={state.probeArgs} onChange={(probeArgs) => patch({ probeArgs })} disabled={busy !== null} />
        </SettingsRow>
        <SettingsRow
          title="Enabled"
          description="Show this agent in the workspace menu."
          control={<SettingsButton label={state.enabled ? 'On' : 'Off'} variant={state.enabled ? 'primary' : 'secondary'} onClick={() => patch({ enabled: !state.enabled })} />}
        />
      </SettingsGroup>
      {error && <SettingsError message={error} />}
      {tested && <p className="mt-2 type-hint normal-case tracking-normal text-muted-foreground" role="status">{tested}</p>}
      <div className="mt-3 flex items-center gap-1.5">
        <SettingsButton label="Cancel" variant="quiet" onClick={onCancel} />
        <SettingsButton label="Test" busy={busy === 'testing'} busyLabel="Testing" disabled={!complete || busy !== null} onClick={() => void test()} />
        <SettingsButton label="Save" variant="primary" busy={busy === 'saving'} busyLabel="Saving" disabled={!complete || busy !== null} onClick={() => void save()} />
        {onRemove && <span className="ml-auto"><SettingsButton label="Remove agent" variant="danger" onClick={onRemove} /></span>}
      </div>
    </>
  );
}
