import { subscribeLoopsNotice } from '../runtime/route-notice.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { showErrorToast } from '../../../components/toast.js';
import { extractHostIdFromId, isRemoteHostId } from '../../../entities/ssh-host/public.js';
import { metrics } from '../../../platform/metrics/index.js';
import {
  loopArchive,
  loopCreate,
  loopUpdate,
} from '../api.js';
import {
  draftFromLoop,
  toScheduleDefinition,
  type LoopDraft,
} from '../model/loop-configuration.js';
import type { LoopView } from '../model/contracts.js';
import type { LoopsRootProps } from '../model/loops-root-props.js';
import { useLoops } from './useLoopsIndex.js';
import { useLoopsRootDrafts } from './useLoopsRootDrafts.js';

/** Definition management actions. Run history shows on each loop. */
export function useLoopsRootController({
  route,
  projects,
  draftRequest,
  draftProjectId,
  draftNotice,
  onNavigate,
  onConfirmLeave,
  onNavigateAfterLeaveConfirmed,
}: LoopsRootProps) {
  const mounted = useRef(true);
  const routeRef = useRef(route);
  routeRef.current = route;
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const { loops, refresh } = useLoops();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => subscribeLoopsNotice(setNotice), []);
  const [confirmDelete, setConfirmDelete] = useState<LoopView | null>(null);
  const drafts = useLoopsRootDrafts({
    route,
    projects,
    draftRequest,
    draftProjectId,
    onNavigate,
  });
  const loop = useMemo(
    () => route.kind === 'loop'
      ? loops.find((candidate) => candidate.id === route.loopId) ?? null
      : null,
    [loops, route],
  );

  useEffect(() => {
    if (route.kind === 'new' && draftNotice) setNotice(draftNotice);
  }, [draftNotice, route.kind]);

  const run = useCallback(async (
    work: () => Promise<void | false>,
    options: { success?: string; failureMessage: string; toastId: string },
  ): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (await work() === false) return;
      if (!mounted.current) return;
      await refresh();
      if (options.success) setNotice(options.success);
    } catch {
      if (mounted.current) {
        setError(options.failureMessage);
        showErrorToast(options.failureMessage, options.toastId);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [refresh]);

  const createLoop = useCallback((draft: LoopDraft): void => {
    void run(async () => {
      const hostId = draft.hostId ?? extractHostIdFromId(draft.projectId);
      await loopCreate(toScheduleDefinition(draft), draft.pendingMcpGrants);
      if (isRemoteHostId(hostId)) {
        metrics.inc('exec_ui_feature_used_total', { feature: 'hosts' });
      }
      if (!mounted.current) return;
      drafts.setDraft(null);
      onNavigate('loops');
    }, {
      success: 'Loop created',
      failureMessage: "Couldn't create the Loop. Try again.",
      toastId: 'loop:create',
    });
  }, [drafts, onNavigate, run]);

  const updateLoop = useCallback((
    target: LoopView,
    draft: LoopDraft,
    state = target.state,
    failureMessage = "Couldn't save the Loop. Try again.",
    toastId = 'loop:save',
  ): void => {
    void run(async () => {
      await loopUpdate(target.id, target.version, toScheduleDefinition(draft), state);
      if (!mounted.current) return;
      drafts.setDraft(null);
    }, {
      success: 'Loop saved',
      failureMessage,
      toastId,
    });
  }, [drafts, run]);

  const togglePause = useCallback((target: LoopView): void => {
    const state = target.state === 'paused' ? 'enabled' : 'paused';
    const failureMessage = state === 'paused'
      ? "Couldn't pause the Loop. Try again."
      : "Couldn't resume the Loop. Try again.";
    updateLoop(target, draftFromLoop(target), state, failureMessage, 'loop:pause');
  }, [updateLoop]);

  const deleteConfirmed = useCallback((): void => {
    const target = confirmDelete;
    setConfirmDelete(null);
    if (!target) return;
    void run(async () => {
      if (!(await onConfirmLeave()) || !mounted.current) return false;
      await loopArchive(target.id, target.version);
      if (!mounted.current) return;
      const currentRoute = routeRef.current;
      if (currentRoute.kind === 'loop' && currentRoute.loopId === target.id) {
        onNavigateAfterLeaveConfirmed('loops');
      }
    }, {
      success: 'Loop deleted',
      failureMessage: "Couldn't delete the Loop. Try again.",
      toastId: 'loop:delete',
    });
  }, [confirmDelete, onConfirmLeave, onNavigateAfterLeaveConfirmed, run]);

  const dismiss = useCallback(() => {
    setError(null);
    setNotice(null);
  }, []);

  return {
    ...drafts,
    busy,
    confirmDelete,
    createLoop,
    deleteConfirmed,
    dismiss,
    error,
    loop,
    notice,
    setConfirmDelete,
    togglePause,
    updateLoop,
  };
}

export type LoopsRootController = ReturnType<typeof useLoopsRootController>;
