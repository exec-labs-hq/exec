import { useState } from 'react';

import type { PresentedBlock, PresentedTone } from '../model/tool-presentation.js';

const TONE_CLASS: Readonly<Record<PresentedTone, string>> = {
  plain: 'text-muted-foreground',
  add: 'text-success',
  remove: 'text-destructive',
  danger: 'text-destructive',
};

/** Compact, copyable, line-numbered content within an expanded tool payload. */
export function ToolPayloadCodeBlock({ presented }: { presented: PresentedBlock }): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const copyText = presented.body ?? presented.lines.map((line) => line.text).join('\n');

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      data-tool-payload-code="true"
      className="ml-4 mt-1 min-w-0 overflow-hidden rounded-sm border border-border bg-card shadow-inset-hairline"
      aria-label={`${presented.title} content`}
    >
      <header className="flex h-7 min-w-0 items-center justify-between gap-2 border-b border-border px-2">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate type-mono font-medium text-foreground">{presented.title}</span>
          <span className="truncate type-hint normal-case tracking-normal text-muted-foreground">
            {presented.mediaType ?? 'Text'}
          </span>
        </span>
        <button
          type="button"
          aria-label={`Copy ${presented.title.toLowerCase()}`}
          onClick={() => void copy()}
          className={`shrink-0 rounded-sm px-1.5 py-0.5 type-hint normal-case tracking-normal transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${copied ? 'text-success' : 'text-muted-foreground'}`}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </header>
      <div className="max-h-80 overflow-x-hidden overflow-y-auto bg-sidebar px-2 py-1.5 type-mono">
        {presented.lines.map((line, index) => (
          <div key={`${index}:${line.text}`} className="grid min-w-0 grid-cols-[2.25rem_minmax(0,1fr)] items-start">
            <span aria-hidden="true" className="select-none pr-2 text-right text-icon-secondary">
              {index + 1}
            </span>
            <span className={`min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] [word-break:break-word] ${TONE_CLASS[line.tone]}`}>
              {line.text === '' ? '\u00a0' : line.text}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
