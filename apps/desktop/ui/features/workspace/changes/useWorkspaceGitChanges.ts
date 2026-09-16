import { useCallback, useEffect, useRef, useState } from 'react';

import type { ChangeEntry } from '../../../entities/workspace/model/files.js';
import { getGitStatus } from '../../../platform/tauri/git/workspace.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import {
  createGitStatusRefreshController,
  type GitStatusRefreshController,
} from './model/git-status-refresh.js';

const GIT_REFRESH_INTERVAL_MS = 3_000;

interface UseWorkspaceGitChangesOptions {
  changesVersion: number;
  enabled: boolean;
  rootPath: string | null;
}

export interface WorkspaceGitChanges {
  changes: ChangeEntry[];
  changesError: string | null;
  changesLoading: boolean;
  refreshGitChanges: () => void;
}

/** Owns visible-worktree Git status polling and its lifecycle. */
export function useWorkspaceGitChanges({
  changesVersion,
  enabled,
  rootPath,
}: UseWorkspaceGitChangesOptions): WorkspaceGitChanges {
  const [changes, setChanges] = useState<ChangeEntry[]>([]);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const gitRefreshRef = useRef<GitStatusRefreshController | null>(null);

  useEffect(() => {
    setChanges([]);
    setChangesError(null);
  }, [rootPath]);

  useEffect(() => {
    if (!rootPath || !enabled) {
      gitRefreshRef.current = null;
      setChangesLoading(false);
      return;
    }

    const controller = createGitStatusRefreshController({
      load: () => {
        setChangesLoading(true);
        setChangesError(null);
        return getGitStatus(rootPath);
      },
      publish: (result) => {
        setChanges(result);
        setChangesLoading(false);
      },
      reject: (error) => {
        setChangesError(errorMessage(error));
        setChangesLoading(false);
      },
      schedule: (delayMs, work) => {
        const timer = window.setTimeout(work, delayMs);
        return () => window.clearTimeout(timer);
      },
      intervalMs: GIT_REFRESH_INTERVAL_MS,
    });
    gitRefreshRef.current = controller;

    const onFocus = (): void => controller.refresh();
    const onVisibilityChange = (): void => {
      if (document.hidden) controller.pause();
      else controller.resume();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (!document.hidden) controller.start();

    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      controller.dispose();
      if (gitRefreshRef.current === controller) gitRefreshRef.current = null;
    };
  }, [changesVersion, enabled, rootPath]);

  const refreshGitChanges = useCallback((): void => {
    gitRefreshRef.current?.refresh();
  }, []);

  return { changes, changesError, changesLoading, refreshGitChanges };
}
