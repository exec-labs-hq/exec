import { useEffect } from 'react';

import { onHarnessEvent } from '../../../../platform/tauri/harness/events.js';
import { clearLiveTailBuffers, recordLiveTailEvent, retainLiveTailOwner } from '../model/live-tail-buffer.js';

/**
 * Buffers active streaming turn deltas at the Console root so opening a working
 * conversation mid-turn (for example on `onLesson` from Home) keeps the start of the reply.
 */
export function useLiveTailCapture(accountKey: string): void {
  useEffect(() => {
    clearLiveTailBuffers();
    const release = retainLiveTailOwner();
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void onHarnessEvent((envelope) => {
      if (!cancelled) recordLiveTailEvent(envelope);
    }).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    }, () => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
      release();
      clearLiveTailBuffers();
    };
  }, [accountKey]);
}
