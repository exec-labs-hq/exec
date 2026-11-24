import { useCallback, useEffect, useRef, useState } from 'react';

import { planFileRead } from '../api/plans.js';

export interface PlanFileTarget {
  folder: string;
  file: string;
  /** The file's revision from the board. A new value reloads the text. */
  revision: string;
}

export interface PlanFileState {
  /** `loading` only while there is nothing to show for this file yet. */
  status: 'loading' | 'ready' | 'error';
  content: string;
  reload: () => Promise<void>;
}

/**
 * Loads one plan file for the drawer and keeps it current.
 *
 * A changed revision reloads in the background while the last text stays on
 * screen. A slow answer for a file the person already left is dropped.
 */
export function usePlanFile(repositoryId: string, target: PlanFileTarget | null): PlanFileState {
  const [state, setState] = useState<{ key: string | null; status: PlanFileState['status']; content: string }>(
    { key: null, status: 'loading', content: '' },
  );
  const token = useRef(0);
  const fileKey = target === null ? null : `${repositoryId}\n${target.folder}\n${target.file}`;
  const folder = target?.folder ?? null;
  const file = target?.file ?? null;
  const revision = target?.revision ?? null;

  const load = useCallback(async (): Promise<void> => {
    if (fileKey === null || folder === null || file === null) return;
    const mine = ++token.current;
    setState((current) => current.key === fileKey ? current : { key: fileKey, status: 'loading', content: '' });
    try {
      const content = await planFileRead(repositoryId, folder, file);
      if (mine === token.current) setState({ key: fileKey, status: 'ready', content });
    } catch {
      if (mine === token.current) {
        setState((current) => current.key === fileKey && current.status === 'ready'
          ? current
          : { key: fileKey, status: 'error', content: '' });
      }
    }
    // `revision` is a dependency so a changed file reloads.
  }, [repositoryId, fileKey, folder, file, revision]);

  useEffect(() => {
    void load();
    return () => {
      token.current += 1;
    };
  }, [load]);

  const current = state.key === fileKey ? state : { status: 'loading' as const, content: '' };
  return { status: current.status, content: current.content, reload: load };
}
