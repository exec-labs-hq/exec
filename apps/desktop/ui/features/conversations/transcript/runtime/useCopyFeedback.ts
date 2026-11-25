import { useCallback, useEffect, useRef, useState } from 'react';
import { showErrorToast } from '../../../../components/toast.js';

const FEEDBACK_MS = 2000;
const COPY_FAILURE_MESSAGE = "Couldn't copy to clipboard. Try again.";

/** Copies text to the clipboard and reports `copied` for a moment so the button can confirm it. */
export function useCopyFeedback(content: string): { copied: boolean; copy: () => Promise<void> } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);
  const copy = useCallback(async (): Promise<void> => {
    if (!content) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      showErrorToast(COPY_FAILURE_MESSAGE, 'clipboard:copy');
      return;
    }
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      showErrorToast(COPY_FAILURE_MESSAGE, 'clipboard:copy');
      return;
    }
    if (!mounted.current) return;
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { setCopied(false); timer.current = null; }, FEEDBACK_MS);
  }, [content]);
  return { copied, copy };
}
