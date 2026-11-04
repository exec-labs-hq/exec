import { useEffect, useRef } from 'react';

import { useLeaveGuard } from '../../../components/navigation-guard/public.js';
import { useStudioWorkspace } from '../../studio/public.js';
import type { TaskResourcePanelController } from './useTaskResourcePanel.js';

/**
 * Leaving this task (another task, Home, a project) goes through the shell's own leave gate.
 * Open Canvases settle first. Unsaved text asks Leave or Stay through the existing prompt. Canvas and
 * Artifact drafts are native drafts: they survive, and the panel restores their references.
 * Hiding the panel never asks, because nothing is unmounted.
 */
export function useTaskLeaveGuard(controller: TaskResourcePanelController): void {
  const owner = useStudioWorkspace();
  const latest = useRef(controller);
  latest.current = controller;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useLeaveGuard(async () => {
    if (!(await owner.settleAll())) return alive.current ? 'unsaved' : 'allow';
    // After this host is gone its buffers are gone too: a late answer never blocks the new owner.
    if (!alive.current) return 'allow';
    const unsavedText = latest.current.state.entries.some((entry) => {
      const tab = entry.tab;
      return tab !== null && (tab.kind === 'edit' || tab.kind === 'diff') && tab.dirty;
    });
    return unsavedText ? 'unsaved' : 'allow';
  });
}
