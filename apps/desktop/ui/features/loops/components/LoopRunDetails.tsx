import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import {
  CheckGlyph,
  ChevronRightGlyph,
  CodeGlyph,
  CopyGlyph,
} from '../../../components/icons/index.js';
import { SECTION_LABEL } from './LoopSurfaceState.js';

const COPIED_NOTICE_MS = 2000;

/** Native copy arrives as text and stays text, including raw diagnostics. */
export function LoopRunDetails({ detail }: { detail: string }): React.JSX.Element {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [expanded, setExpanded] = useState(false);
  // New details start collapsed and uncopied; the copied note fades after two seconds.
  useEffect(() => {
    setCopyState('idle');
    setExpanded(false);
  }, [detail]);
  useEffect(() => {
    if (copyState !== 'copied') return undefined;
    const timer = setTimeout(() => setCopyState('idle'), COPIED_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [copyState]);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(detail);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  };

  return (
    <section className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline">
      <div className="flex items-center justify-between gap-3 bg-muted/20 px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="flex text-muted-foreground">
            <Icon icon={CodeGlyph} size="xsm" color="inherit" />
          </span>
          <h2 className={SECTION_LABEL}>Details</h2>
          <span aria-live="polite" className="text-[11.5px] text-muted-foreground">
            {copyState === 'copied'
              ? 'Details copied.'
              : copyState === 'failed'
                ? "Couldn't copy details. Select and copy the text below."
                : null}
          </span>
        </div>
        <Button
          label="Copy details"
          variant="secondary"
          size="sm"
          icon={<Icon icon={copyState === 'copied' ? CheckGlyph : CopyGlyph} size="xsm" color="inherit" />}
          onClick={() => void copy()}
        />
      </div>
      <details
        key={detail}
        className="group border-t border-border"
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm px-4 py-2.5 text-[12px] font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <span
            aria-hidden="true"
            className="flex shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-open:rotate-90"
          >
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
          <span>{expanded ? 'Hide details' : 'Show details'}</span>
        </summary>
        <div className="px-4 pb-3.5">
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border/80 bg-background/70 p-3 font-mono text-[11.5px] leading-relaxed text-foreground">
            {detail}
          </pre>
        </div>
      </details>
    </section>
  );
}
