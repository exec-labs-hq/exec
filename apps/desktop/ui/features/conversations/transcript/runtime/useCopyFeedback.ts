import { useCallback, useEffect, useRef, useState } from 'react';

const FEEDBACK_MS = 2000;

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
    if (!content || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(content);
    } catch {
      return; // A refused clipboard write is not worth interrupting the person for.
    }
    if (!mounted.current) return;
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { setCopied(false); timer.current = null; }, FEEDBACK_MS);
  }, [content]);
  return { copied, copy };
}
