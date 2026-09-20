import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  goalScheduleArchive,
  goalScheduleCreate,
  goalScheduleUpdate,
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

/** Definition management actions. Goal executions stay on the Goal board. */
export function useLoopsRootController({
  route,
  projects,
  draftObjective,
  draftProjectId,
  draftNotice,
  onNavigate,
}: LoopsRootProps) {
  const { loops, refresh } = useLoops();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<LoopView | null>(null);
  const drafts = useLoopsRootDrafts({
    route,
    projects,
    draftObjective,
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

  const run = useCallback(async (work: () => Promise<void>, success?: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await refresh();
      if (success) setNotice(success);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const createLoop = useCallback((draft: LoopDraft): void => {
    void run(async () => {
      await goalScheduleCreate(toScheduleDefinition(draft));
      drafts.setDraft(null);
      onNavigate('loops');
    }, 'Schedule created');
  }, [drafts, onNavigate, run]);

  const updateLoop = useCallback((target: LoopView, draft: LoopDraft, state = target.state): void => {
    void run(async () => {
      await goalScheduleUpdate(target.id, target.version, toScheduleDefinition(draft), state);
      drafts.setDraft(null);
    }, 'Schedule saved');
  }, [drafts, run]);

  const togglePause = useCallback((target: LoopView): void => {
    const state = target.state === 'paused' ? 'enabled' : 'paused';
    updateLoop(target, draftFromLoop(target), state);
  }, [updateLoop]);

  const deleteConfirmed = useCallback((): void => {
    const target = confirmDelete;
    setConfirmDelete(null);
    if (!target) return;
    void run(async () => {
      await goalScheduleArchive(target.id, target.version);
      onNavigate('loops');
    }, 'Schedule deleted');
  }, [confirmDelete, onNavigate, run]);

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

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return 'That could not be completed. Try again.';
}

export type LoopsRootController = ReturnType<typeof useLoopsRootController>;
