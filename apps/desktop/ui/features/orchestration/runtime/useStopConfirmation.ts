import { useCallback, useState } from 'react';

import { orchestrationStopPreview, orchestrationStopScope } from '../api/workers.js';
import type { StopPreview, WorkerView } from '../model/contracts.js';

const STALE_STOP_MESSAGE = 'The work changed. Review the current affected work before stopping.';
const STOP_FAILURE_MESSAGE = 'The work could not be stopped. Review the current work and try again if it is still active.';

interface StopDialogState {
  target: WorkerView;
  preview: StopPreview;
  error: string | null;
  canRetry: boolean;
  needsPreviewRefresh: boolean;
}

interface StopFailure {
  code?: unknown;
  message?: unknown;
  retryable?: unknown;
}

/** Owns preview, confirmation, stale-plan refresh, and error recovery. */
export function useStopConfirmation(refresh: () => Promise<void>) {
  const [dialog, setDialog] = useState<StopDialogState | null>(null);
  const [checkingWorkerId, setCheckingWorkerId] = useState<string | null>(null);
  const [previewErrorWorkerId, setPreviewErrorWorkerId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const requestStop = useCallback(async (target: WorkerView) => {
    if (checkingWorkerId !== null || confirming) return;
    setCheckingWorkerId(target.id);
    setPreviewErrorWorkerId(null);
    try {
      const preview = await orchestrationStopPreview(target.id);
      setDialog({ target, preview, error: null, canRetry: true, needsPreviewRefresh: false });
    } catch {
      setPreviewErrorWorkerId(target.id);
    } finally {
      setCheckingWorkerId(null);
    }
  }, [checkingWorkerId, confirming]);

  const cancelStop = useCallback(() => {
    if (!confirming) setDialog(null);
  }, [confirming]);

  const refreshStalePreview = useCallback(async (current: StopDialogState) => {
    setCheckingWorkerId(current.target.id);
    setDialog({ ...current, error: STALE_STOP_MESSAGE, canRetry: false, needsPreviewRefresh: true });
    try {
      const preview = await orchestrationStopPreview(current.preview.workerId);
      setDialog({
        target: current.target,
        preview,
        error: STALE_STOP_MESSAGE,
        canRetry: true,
        needsPreviewRefresh: false,
      });
      await refresh();
    } catch {
      setDialog({
        ...current,
        error: 'The work changed. Refresh the affected work before stopping.',
        canRetry: true,
        needsPreviewRefresh: true,
      });
    } finally {
      setCheckingWorkerId(null);
    }
  }, [refresh]);

  const confirmStop = useCallback(async () => {
    const current = dialog;
    if (!current || confirming || checkingWorkerId !== null || !current.canRetry) return;
    if (current.needsPreviewRefresh) {
      await refreshStalePreview(current);
      return;
    }
    setConfirming(true);
    try {
      await orchestrationStopScope(current.preview.workerId, current.preview.treeVersion);
      setDialog(null);
      await refresh();
    } catch (error) {
      const failure = error as StopFailure;
      if (failure.code === 'stop_operation_stale') {
        await refreshStalePreview(current);
      } else {
        setDialog({
          ...current,
          error: failureMessage(failure),
          canRetry: failure.retryable === true,
          needsPreviewRefresh: false,
        });
      }
    } finally {
      setConfirming(false);
    }
  }, [checkingWorkerId, confirming, dialog, refresh, refreshStalePreview]);

  return {
    dialog,
    checkingWorkerId,
    previewErrorWorkerId,
    confirming,
    requestStop,
    cancelStop,
    confirmStop,
  };
}

function failureMessage(error: StopFailure): string {
  return typeof error.message === 'string' && error.message.trim()
    ? error.message
    : STOP_FAILURE_MESSAGE;
}
