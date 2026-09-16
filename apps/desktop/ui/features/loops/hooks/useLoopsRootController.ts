import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  loopAttentionAcknowledge,
  loopCreate,
  loopDelete,
  loopRunRetry,
  loopRunStart,
  loopRunStop,
  loopSyncRetry,
  loopUpdate,
} from '../api.js';
import {
  draftFromLoop,
  toDefinition,
  type LoopDraft,
} from '../model/loop-configuration.js';
import { reasonText } from '../model/loop-run-presentation.js';
import type { LoopRun, LoopView } from '../model/contracts.js';
import { loopRoute } from '../model/route.js';
import type { LoopsRootProps } from '../model/loops-root-props.js';
import { useLoops } from './useLoopsIndex.js';
import { useLoopActions } from './useLoopActions.js';
import { useLoopsRootDrafts } from './useLoopsRootDrafts.js';

/** Feature controller for route state and all native Loop actions. */
export function useLoopsRootController({
  route,
  projects,
  draftObjective,
  draftProjectId,
  draftNotice,
  onNavigate,
  onOpenThread,
}: LoopsRootProps) {
  const { loops, refresh } = useLoops();
  const [reportRun, setReportRun] = useState<LoopRun | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<LoopView | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<LoopRun | null>(null);
  const { busy, error, notice, run, openRun, showNotice, dismiss } = useLoopActions({
    refresh,
    onOpenThread,
  });
  const drafts = useLoopsRootDrafts({
    route,
    projects,
    draftObjective,
    draftProjectId,
    onNavigate,
  });

  const loop = useMemo(
    () =>
      route.kind === 'loop'
        ? loops.find((candidate) => candidate.id === route.loopId) ?? null
        : null,
    [loops, route],
  );

  // Anything Home could not bring with it is said here, where the person can
  // still act on it, rather than being dropped in silence.
  useEffect(() => {
    if (route.kind === 'new' && draftNotice) showNotice(draftNotice);
  }, [route.kind, draftNotice, showNotice]);

  const createLoop = useCallback((draft: LoopDraft): void => {
    void run(async () => {
      const created = await loopCreate(toDefinition(draft));
      drafts.setDraft(null);
      onNavigate(loopRoute(created.id));
    });
  }, [drafts, onNavigate, run]);

  const updateLoop = useCallback((loop: LoopView, draft: LoopDraft): void => {
    void run(async () => {
      await loopUpdate(loop.id, loop.version, toDefinition(draft));
      drafts.setDraft(null);
    }, 'Loop updated');
  }, [drafts, run]);

  const runNow = useCallback((loop: LoopView): void => {
    void run(async () => {
      // A fresh request id per click, so a genuine second click starts a
      // second Run while a retried delivery of one click does not.
      const outcome = await loopRunStart(loop.id, crypto.randomUUID());
      if (!outcome.admitted && outcome.reasonCode) {
        showNotice(reasonText(outcome.reasonCode) ?? 'This Loop is already running.');
      }
    });
  }, [run, showNotice]);

  const togglePause = useCallback((loop: LoopView): void => {
    void run(async () => {
      await loopUpdate(
        loop.id,
        loop.version,
        toDefinition(draftFromLoop(loop)),
        loop.state === 'paused' ? 'enabled' : 'paused',
      );
    });
  }, [run]);

  const retryRun = useCallback((runTarget: LoopRun): void => {
    void run(async () => {
      await loopRunRetry(runTarget.id, runTarget.version);
    }, 'Run queued again');
  }, [run]);

  const retrySync = useCallback((loop: LoopView): void => {
    void run(async () => {
      await loopSyncRetry('loop', loop.id);
    }, 'Trying again');
  }, [run]);

  const acknowledgeRun = useCallback((runTarget: LoopRun): void => {
    void run(async () => {
      await loopAttentionAcknowledge(runTarget.id);
    }, 'Marked as seen');
  }, [run]);

  const deleteConfirmed = useCallback((): void => {
    const target = confirmDelete;
    setConfirmDelete(null);
    if (!target) return;
    void run(async () => {
      await loopDelete(target.id, target.version);
      onNavigate('loops');
    }, 'Loop deleted');
  }, [confirmDelete, onNavigate, run]);

  const cancelConfirmed = useCallback((): void => {
    const target = confirmCancel;
    setConfirmCancel(null);
    if (!target) return;
    void run(async () => {
      await loopRunStop(target.id, target.version);
    }, 'Run canceled');
  }, [confirmCancel, run]);

  return {
    ...drafts,
    acknowledgeRun,
    busy,
    cancelConfirmed,
    confirmCancel,
    confirmDelete,
    createLoop,
    deleteConfirmed,
    dismiss,
    error,
    loop,
    notice,
    openRun,
    reportRun,
    retryRun,
    retrySync,
    runNow,
    setConfirmCancel,
    setConfirmDelete,
    setReportRun,
    togglePause,
    updateLoop,
  };
}

export type LoopsRootController = ReturnType<typeof useLoopsRootController>;
