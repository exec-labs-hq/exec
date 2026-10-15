import { subscribeLoopsNotice } from '../runtime/route-notice.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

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

  const run = useCallback(async (work: () => Promise<void | false>, success?: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (await work() === false) return;
      if (!mounted.current) return;
      await refresh();
      if (success) setNotice(success);
    } catch (failure) {
      if (mounted.current) setError(errorText(failure));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [refresh]);

  const createLoop = useCallback((draft: LoopDraft): void => {
    void run(async () => {
      await loopCreate(toScheduleDefinition(draft));
      if (!mounted.current) return;
      drafts.setDraft(null);
      onNavigate('loops');
    }, 'Loop created');
  }, [drafts, onNavigate, run]);

  const updateLoop = useCallback((target: LoopView, draft: LoopDraft, state = target.state): void => {
    void run(async () => {
      await loopUpdate(target.id, target.version, toScheduleDefinition(draft), state);
      if (!mounted.current) return;
      drafts.setDraft(null);
    }, 'Loop saved');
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
      if (!(await onConfirmLeave()) || !mounted.current) return false;
      await loopArchive(target.id, target.version);
      if (!mounted.current) return;
      const currentRoute = routeRef.current;
      if (currentRoute.kind === 'loop' && currentRoute.loopId === target.id) {
        onNavigateAfterLeaveConfirmed('loops');
      }
    }, 'Loop deleted');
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

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return 'That could not be completed. Try again.';
}

export type LoopsRootController = ReturnType<typeof useLoopsRootController>;
