import { useEffect, useRef, useState } from 'react';
import { showErrorToast } from '../../../../components/toast.js';
import type { ThreadCodeArtifactProps } from '../model/thread-primitives.js';

/** Bounded code artifact with a direct copy action. */
export function ThreadCodeArtifact({ filename, language, code }: ThreadCodeArtifactProps): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const copy = async (): Promise<void> => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setCopied(false);
      showErrorToast("Couldn't copy to clipboard. Try again.", 'clipboard:copy');
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    } catch {
      setCopied(false);
      showErrorToast("Couldn't copy to clipboard. Try again.", 'clipboard:copy');
    }
  };

  return (
    <section className="w-full min-w-0 max-w-full overflow-hidden rounded-card border border-border bg-card shadow-inset-hairline" aria-label={`${filename} code artifact`}>
      <header className="flex items-center justify-between border-b border-border px-3 py-2">
        <div className="min-w-0">
          <span className="type-button text-foreground">{filename}</span>
          {language && <span className="ml-2 type-hint normal-case tracking-normal text-muted-foreground">{language}</span>}
        </div>
        <button
          type="button"
          onClick={() => void copy()}
          className="rounded-sm px-2 py-1 type-button text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </header>
      <pre className="max-h-80 overflow-auto bg-sidebar px-2.5 py-2 type-mono text-foreground break-words [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap">
        {code}
      </pre>
    </section>
  );
}
