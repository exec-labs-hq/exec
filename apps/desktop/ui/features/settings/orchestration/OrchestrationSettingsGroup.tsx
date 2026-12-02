/** The delegation controls for managed chats. */
import { useEffect, useRef, useState } from 'react';

import { SettingsRowSkeleton } from '../../../components/skeletons/index.js';
import { createLogger } from '../../../platform/logging/index.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { isServiceError } from '../../../platform/tauri/client.js';
import {
  orchestrationGetSettings,
  orchestrationUpdateSettings,
  type OrchestrationSettings,
} from '../../orchestration/public.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
} from '../primitives/public.js';

const log = createLogger('orchestration-settings');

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

export function OrchestrationSettingsGroup({ onRecovered }: { onRecovered?: () => void } = {}): React.JSX.Element {
  const [settings, setSettings] = useState<OrchestrationSettings | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadFailure, setLoadFailure] = useState<'api' | 'other' | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  const mountedRef = useRef(true);
  const saveSeqRef = useRef(0);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const confirmedSettingsRef = useRef<OrchestrationSettings | null>(null);
  const latestSettingsRef = useRef<OrchestrationSettings | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    const seqAtLoad = saveSeqRef.current;
    orchestrationGetSettings()
      .then((value) => {
        if (!live || !mountedRef.current) return;
        if (saveSeqRef.current === seqAtLoad) {
          confirmedSettingsRef.current = value;
          latestSettingsRef.current = value;
          setSettings(value);
        }
        if (attempt > 0) onRecovered?.();
      })
      .catch((error: unknown) => {
        if (live && mountedRef.current) {
          setLoadFailure(isOssMode() && isServiceError(error) && error.code === 'cloud_unavailable' ? 'api' : 'other');
        }
      });
    return () => {
      live = false;
    };
  }, [attempt, onRecovered]);

  const retry = (): void => {
    log.debug('retrying settings load');
    setLoadFailure(null);
    setAttempt((current) => current + 1);
  };

  const save = (patch: Partial<OrchestrationSettings>): void => {
    const current = latestSettingsRef.current ?? settings;
    if (!current) return;
    const next: OrchestrationSettings = { ...current, ...patch };
    latestSettingsRef.current = next;
    const seq = ++saveSeqRef.current;
    setSettings(next);
    setSaveFailed(false);
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          const confirmed = await orchestrationUpdateSettings(next);
          confirmedSettingsRef.current = confirmed;
          if (mountedRef.current && saveSeqRef.current === seq) {
            latestSettingsRef.current = confirmed;
            setSettings(confirmed);
            setSaveFailed(false);
          }
        } catch {
          if (!mountedRef.current) return;
          setSaveFailed(true);
          if (saveSeqRef.current === seq) {
            latestSettingsRef.current = confirmedSettingsRef.current;
            setSettings(confirmedSettingsRef.current);
          }
        }
      });
  };

  return (
    <SettingsGroup title="Delegation" labelledBy="delegation-heading">
      {saveFailed && <SettingsError message="That change could not be saved." onDismiss={() => setSaveFailed(false)} />}
      {settings ? (
        <>
          <SettingsRow
            title="Let a chat delegate work"
            description="When on, a chat can start and coordinate worker agents to read or edit files."
            control={<SettingsSegmented ariaLabel="Delegation enabled" value={settings.delegationEnabled ? 'on' : 'off'} options={ON_OFF} onChange={(value) => save({ delegationEnabled: value === 'on' })} />}
          />
          <SettingsRow
            title="Let workers race in isolated worktrees (RSI Swarm)"
            description="When on, the lead can test competing ideas in parallel temporary worktrees, apply the winning changes, and delete the temporary worktrees automatically."
            control={<SettingsSegmented ariaLabel="RSI Swarm enabled" value={settings.rsiSwarmEnabled ? 'on' : 'off'} options={ON_OFF} onChange={(value) => save({ rsiSwarmEnabled: value === 'on' })} />}
          />
        </>
      ) : loadFailure ? (
        <>
          <SettingsError
            title="Couldn't load Orchestration settings"
            message={loadFailure === 'api' ? "Exec couldn't reach the self-hosted API." : 'Try loading your settings again.'}
            action={{ label: 'Try again', onClick: retry }}
          />
          <SettingsRow
            title="Delegation preferences"
            description={loadFailure === 'api' ? 'Start the Exec API, then try again.' : 'Load your saved preferences to make changes.'}
            control={<SettingsButton label="Try again" onClick={retry} />}
          />
        </>
      ) : (
        <div role="status">
          <p className="sr-only">Loading delegation preferences</p>
          <div aria-hidden="true"><SettingsRowSkeleton count={2} /></div>
        </div>
      )}
    </SettingsGroup>
  );
}
