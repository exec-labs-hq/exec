import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';

/** Native copy arrives as text and stays text, including raw diagnostics. */
export function LoopRunDetails({ detail }: { detail: string }): React.JSX.Element {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async (): Promise<void> => {
    try { await navigator.clipboard.writeText(detail); setCopyState('copied'); }
    catch { setCopyState('failed'); }
  };
  return (
    <section className="overflow-hidden rounded-card border border-border bg-card/40">
      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
        <span className="text-[12.5px] font-medium text-foreground">Details</span>
        <Button label="Copy details" variant="secondary" size="sm" onClick={() => void copy()} />
      </div>
      <details className="border-t border-border">
        <summary className="interactive-surface cursor-pointer rounded-sm px-3.5 py-2.5 text-[12px] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">Show details</summary>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words px-3.5 pb-3 font-mono text-[11.5px] leading-relaxed text-foreground">{detail}</pre>
      </details>
      <p aria-live="polite" className="px-3.5 text-[11.5px] text-muted-foreground">{copyState === 'copied' ? 'Details copied.' : copyState === 'failed' ? "Couldn't copy details. Select and copy the text above." : null}</p>
    </section>
  );
}
