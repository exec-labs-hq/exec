import { useCallback, useState } from 'react';
import { orchestrationStopPreview, orchestrationStopScope, type StopPreview } from '../../orchestration/public.js';

const FAILURE = 'Could not stop this work. Try again.';
const STALE = 'This work changed. Review what will stop and try again.';

interface Dialog { title: string; preview: StopPreview; error: string | null; refreshing: boolean }
const isStale = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'stop_operation_stale';

/**
 * Stop one chip. The preview names the canonical worker and tree version, and
 * every attempt takes a fresh preview. A stop that would also end other active
 * work asks first, through the shared confirmation dialog.
 */
export function usePersonalStop(refresh?: () => void) {
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [confirming, setConfirming] = useState(false);

  const submit = useCallback(async (preview: StopPreview): Promise<void> => {
    await orchestrationStopScope(preview.workerId, preview.treeVersion);
    refresh?.();
  }, [refresh]);

  const request = useCallback(async (presentationId: string, title: string): Promise<void> => {
    if (checkingId !== null || confirming) return;
    setCheckingId(presentationId);
    setFailure(null);
    try {
      let preview = await orchestrationStopPreview(presentationId);
      if ((preview.activeDescendantCount ?? 0) > 0) { setDialog({ title, preview, error: null, refreshing: false }); return; }
      try {
        await submit(preview);
      } catch (error) {
        if (!isStale(error)) throw error;
        preview = await orchestrationStopPreview(presentationId);
        if ((preview.activeDescendantCount ?? 0) > 0) setDialog({ title, preview, error: STALE, refreshing: false });
        else await submit(preview);
      }
    } catch {
      setFailure(FAILURE);
      refresh?.();
    } finally {
      setCheckingId(null);
    }
  }, [checkingId, confirming, refresh, submit]);

  const confirm = useCallback(async (): Promise<void> => {
    if (!dialog || confirming) return;
    setConfirming(true);
    try {
      if (dialog.refreshing) {
        setDialog({ ...dialog, preview: await orchestrationStopPreview(dialog.preview.workerId), refreshing: false });
      } else {
        await submit(dialog.preview);
        setDialog(null);
      }
    } catch (error) {
      setDialog({ ...dialog, error: isStale(error) ? STALE : FAILURE, refreshing: isStale(error) });
    } finally {
      setConfirming(false);
    }
  }, [confirming, dialog, submit]);

  return { checkingId, failure, dialog, confirming, request, confirm,
    cancel: useCallback(() => { if (!confirming) setDialog(null); }, [confirming]) };
}
