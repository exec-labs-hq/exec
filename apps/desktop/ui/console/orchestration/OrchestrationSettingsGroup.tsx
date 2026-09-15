/**
 * The orchestration controls under Agent settings.
 *
 * Delegation is a capability of a Managed chat, so its limits live with the
 * agents that do the work rather than in a page of their own. Every control
 * writes through the same finite native command; native clamps a request to
 * what this build can actually run, so the value shown is always the value used.
 *
 * Feature: `planning/features/2026-09-13-default-managed-chat-orchestration.md`.
 */
import { useEffect, useState } from 'react';
import {
  orchestrationGetSettings,
  orchestrationUpdateSettings,
} from '../../shared/ipc.js';
import type { OrchestrationSettings } from '../../shared/orchestration-types.js';
import {
  SettingsError,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
} from '../settings/SettingsPrimitives.js';

const WORKER_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8].map((value) => ({
  value: String(value),
  label: String(value),
}));

const MUTATION_OPTIONS = [1, 2].map((value) => ({
  value: String(value),
  label: String(value),
}));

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
    // Optimistic: the row reflects the choice immediately, and native's clamped
    // answer replaces it, so an out-of-range request visibly settles rather
    // than silently succeeding.
    setSettings(next);
    setError(null);
    orchestrationUpdateSettings(next)
      .then((confirmed) => setSettings(confirmed))
      .catch(() => setError('That change could not be saved.'));
  };

  return (
    <SettingsGroup title="Orchestration" labelledBy="orchestration-heading">
      {error && (
        <div className="px-3.5 py-3">
          <SettingsError message={error} />
        </div>
      )}
      <SettingsRow
        title="Let a chat delegate work"
        description="When on, a Managed chat can start worker chats in the same worktree when it decides that is useful."
        control={
          <SettingsSegmented
            ariaLabel="Delegation enabled"
            value={settings?.delegationEnabled ? 'on' : 'off'}
            options={ON_OFF}
            onChange={(value) =>
              settings && save({ ...settings, delegationEnabled: value === 'on' })
            }
          />
        }
      />
      <SettingsRow
        title="Maximum active workers"
        description="How many workers may run at once across all your chats."
        control={
          <SettingsSegmented
            ariaLabel="Maximum active workers"
            value={String(settings?.maxActiveWorkers ?? 4)}
            options={WORKER_OPTIONS}
            onChange={(value) =>
              settings && save({ ...settings, maxActiveWorkers: Number(value) })
            }
          />
        }
      />
      <SettingsRow
        title="Maximum active file-changing workers"
        description="Only this many workers may change files at once. One is the safe default while they share a worktree."
        control={
          <SettingsSegmented
            ariaLabel="Maximum active file-changing workers"
            value={String(settings?.maxActiveMutationWorkers ?? 1)}
            options={MUTATION_OPTIONS}
            onChange={(value) =>
              settings && save({ ...settings, maxActiveMutationWorkers: Number(value) })
            }
          />
        }
      />
      <SettingsRow
        title="Open worker tabs in the background"
        description="A new worker tab opens without stealing focus from the chat you are in."
        control={
          <SettingsSegmented
            ariaLabel="Open worker tabs in the background"
            value={settings?.openTabsInBackground ? 'on' : 'off'}
            options={ON_OFF}
            onChange={(value) =>
              settings && save({ ...settings, openTabsInBackground: value === 'on' })
            }
          />
        }
      />
    </SettingsGroup>
  );
}
