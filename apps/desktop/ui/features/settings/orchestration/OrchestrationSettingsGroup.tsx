/** The delegation controls for managed chats. */
import { useEffect, useState } from 'react';

import {
  orchestrationGetSettings,
  orchestrationUpdateSettings,
  type OrchestrationSettings,
} from '../../orchestration/public.js';
import {
  SettingsError,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
} from '../primitives/public.js';

// Worker concurrency is deliberately not a setting.
//
// How much parallelism a piece of work wants is a property of that work, and
// the orchestrator is the only thing that knows it. A number chosen once in
// Settings is either too low for a large migration or too high for a small
// question, and it is wrong silently. The remaining bounds live where they
// belong: a machine ceiling in native code protects the computer, and the
// single-writer rule protects the worktree.
const ON_OFF = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
] as const;

export function OrchestrationSettingsGroup(): React.JSX.Element {
  const [settings, setSettings] = useState<OrchestrationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    orchestrationGetSettings()
      .then((value) => {
        if (live) setSettings(value);
      })
      .catch(() => {
        if (live) setError('Orchestration settings are unavailable right now.');
      });
    return () => {
      live = false;
    };
  }, []);

  const save = (next: OrchestrationSettings): void => {
    // Optimistic: the switch reflects the choice immediately, and rolls back if
    // the save fails so an unsaved change never appears to have taken effect.
    const previous = settings;
    setSettings(next);
    setError(null);
    orchestrationUpdateSettings(next)
      .then((confirmed) => setSettings(confirmed))
      .catch(() => {
        setSettings(previous);
        setError('That change could not be saved.');
      });
  };

  return (
    <SettingsGroup title="Delegation" labelledBy="delegation-heading">
      {error && <SettingsError message={error} onDismiss={() => setError(null)} />}
      <SettingsRow
        title="Let a chat delegate work"
        description="When on, a chat can start and coordinate worker agents to read or edit files."
        control={<SettingsSegmented ariaLabel="Delegation enabled" value={settings?.delegationEnabled ? 'on' : 'off'} options={ON_OFF} onChange={(value) => settings && save({ ...settings, delegationEnabled: value === 'on' })} />}
      />
      <SettingsRow
        title="Let workers race in isolated worktrees (RSI Swarm)"
        description="When on, the lead can test competing ideas in parallel temporary worktrees, apply the winning changes, and delete the temporary worktrees automatically."
        control={<SettingsSegmented ariaLabel="RSI Swarm enabled" value={settings?.rsiSwarmEnabled ? 'on' : 'off'} options={ON_OFF} onChange={(value) => settings && save({ ...settings, rsiSwarmEnabled: value === 'on' })} />}
      />
    </SettingsGroup>
  );
}
