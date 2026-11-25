import { useCallback, useEffect, useRef, useState } from 'react';
import { showErrorToast } from '../../../../components/toast.js';
import type { OutputContentPart } from '../../../../entities/workspace-tab/model/output-content.js';
import { OutputCopyError, readOutputContent } from '../api/read-output-content.js';

export type OutputCopyState = 'idle' | 'copying' | 'copied';

function waitForClipboard(write: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason ?? new DOMException('Cancelled', 'AbortError'));
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
    void write.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

/** Keep the clipboard request in the click gesture, including WebKit's asynchronous data path. */
export function useOutputCopy(sources: readonly OutputContentPart[]) {
  const [state, setState] = useState<OutputCopyState>('idle');
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const reset = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    setState('idle');
    setError(null);
    return () => {
      active.current?.abort();
      active.current = null;
      if (reset.current !== null) clearTimeout(reset.current);
    };
  }, [sources]);

  const copy = useCallback(async () => {
    if (active.current !== null) return;
    const controller = new AbortController();
    active.current = controller;
    if (reset.current !== null) clearTimeout(reset.current);
    setState('copying');
    setError(null);
    const timeout = setTimeout(() => controller.abort(new OutputCopyError('Copy took too long. Try again.')), 30_000);
    let content: Promise<string> | undefined;
    let data: Promise<Blob> | undefined;
    try {
      content = readOutputContent(sources, controller.signal);
      if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function') {
        // Promise-backed data keeps native clipboard permission attached to the original click.
        data = content.then((text) => {
          if (controller.signal.aborted) throw controller.signal.reason;
          return new Blob([text], { type: 'text/plain' });
        });
        await waitForClipboard(navigator.clipboard.write([new ClipboardItem({ 'text/plain': data })]), controller.signal);
      } else {
        const text = await content;
        if (controller.signal.aborted) return;
        await waitForClipboard(navigator.clipboard.writeText(text), controller.signal);
      }
      if (active.current !== controller || controller.signal.aborted) return;
      setState('copied');
      reset.current = setTimeout(() => setState('idle'), 1500);
    } catch (cause: unknown) {
      controller.abort();
      if (active.current !== controller) return;
      setState('idle');
      const message = cause instanceof OutputCopyError ? cause.message : "Couldn't copy to clipboard. Try again.";
      setError(message);
      showErrorToast(message, 'clipboard:copy');
    } finally {
      // Consume a pending source rejection if clipboard permission failed before data was ready.
      void content?.catch(() => {});
      void data?.catch(() => {});
      clearTimeout(timeout);
      if (active.current === controller) active.current = null;
    }
  }, [sources]);
  return { copy, state, error };
}
