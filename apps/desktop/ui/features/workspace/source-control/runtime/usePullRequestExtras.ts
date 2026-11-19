import { useEffect, useRef, useState } from 'react';
import {
  getPullRequestCheckLog,
  runPullRequestExtra,
  type PullRequestExtraAction,
} from '../../../../platform/tauri/git/pull-request-extras.js';
import { getPullRequest } from '../../../../platform/tauri/git/pull-requests.js';
import { sourceControlError, hasUnknownOutcome } from '../model/error-copy.js';

export function usePullRequestExtras(
  rootPath: string,
  number: number,
  onChanged: () => Promise<void>,
  onBusyChange?: (busy: boolean) => void,
  repositoryKey?: string,
) {
  const live = useRef(false);
  const inFlight = useRef(false);
  const uncertainRef = useRef(false);
  const [uncertain, setUncertain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<{ text: string; truncated: boolean } | null>(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      onBusyChange?.(false);
    };
  }, [onBusyChange]);
  const perform = async (work: () => Promise<void>): Promise<boolean> => {
    if (!live.current || inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (reason) {
      if (live.current) {
        if (hasUnknownOutcome(reason)) {
          uncertainRef.current = true;
          setUncertain(true);
        }
        setError(sourceControlError(reason));
      }
      return false;
    } finally {
      inFlight.current = false;
      if (live.current) {
        setBusy(false);
        onBusyChange?.(false);
      }
    }
  };
  const run = (action: PullRequestExtraAction): Promise<boolean> =>
    uncertainRef.current
      ? Promise.resolve(false)
      : perform(async () => {
          if (!repositoryKey) throw { code: 'provider_repository_changed' };
          await runPullRequestExtra(rootPath, action, repositoryKey);
          if (live.current) {
            try {
              await onChanged();
            } catch {
              setError('The action completed. Refresh the pull request to see its latest state.');
            }
          }
        });
  const readLog = (runId: number): Promise<boolean> =>
    perform(async () => {
      if (!repositoryKey) throw { code: 'provider_repository_changed' };
      const result = await getPullRequestCheckLog(rootPath, number, runId, repositoryKey);
      if (live.current) setLog(result);
    });
  const resync = (): Promise<boolean> =>
    perform(async () => {
      await getPullRequest(rootPath, number);
      if (!live.current) return;
      await onChanged();
      uncertainRef.current = false;
      setUncertain(false);
    });
  return {
    busy,
    error,
    log,
    uncertain,
    run,
    readLog,
    resync,
    dismissError: () => setError(null),
  };
}
