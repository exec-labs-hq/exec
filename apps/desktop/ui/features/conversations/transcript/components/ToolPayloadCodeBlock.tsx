import type { PresentedBlock, PresentedTone } from '../model/tool-presentation.js';
import type { OutputCopyState } from '../runtime/useOutputCopy.js';

const TONE_CLASS: Readonly<Record<PresentedTone, string>> = {
  plain: 'text-muted-foreground', add: 'text-success', remove: 'text-destructive', danger: 'text-destructive',
};

interface ToolPayloadCodeBlockProps {
  presented: PresentedBlock;
  onCopy: () => void;
  copyState: OutputCopyState;
  copyError: string | null;
  empty: boolean;
  message: string | null;
  unavailable: string | null;
}

/** One card for parameters and results, independent of how their full content is stored. */
export function ToolPayloadCodeBlock({
  presented, onCopy, copyState, copyError, empty, message, unavailable,
}: ToolPayloadCodeBlockProps): React.JSX.Element {
  return (
    <section data-tool-payload-code="true"
      className="ml-4 mt-1 min-w-0 overflow-hidden rounded-sm border border-border bg-card shadow-inset-hairline"
      aria-label={`${presented.title} content`}>
      <header className="flex h-7 min-w-0 items-center justify-end border-b border-border px-2">
        <button type="button" aria-label={`Copy ${presented.title.toLowerCase()}`}
          title={unavailable ?? copyError ?? (empty ? 'No content to copy' : `Copy complete ${presented.title.toLowerCase()}`)}
          disabled={empty || unavailable !== null || copyState === 'copying'} aria-busy={copyState === 'copying'} onClick={onCopy}
          className={`min-w-0 truncate rounded-sm px-1.5 py-0.5 type-hint normal-case tracking-normal transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground disabled:cursor-default disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${copyError !== null ? 'text-destructive' : copyState === 'copied' ? 'text-success' : 'text-muted-foreground'}`}>
          <span role={copyError !== null ? 'alert' : undefined} aria-live="polite">{copyError !== null ? 'Could not copy this content, try copying again' : copyState === 'copying' ? 'Copying...' : copyState === 'copied' ? 'Copied' : 'Copy'}</span>
        </button>
      </header>
      <div className="overflow-hidden bg-sidebar px-2 py-1.5 type-mono">
        {message !== null ? (
          <p className="type-hint normal-case tracking-normal text-muted-foreground">{message}</p>
        ) : presented.lines.map((line, index) => (
          <div key={`${index}:${line.text}`} className="grid min-w-0 grid-cols-[2.25rem_minmax(0,1fr)] items-start">
            <span aria-hidden="true" className="select-none pr-2 text-right text-icon-secondary">{index + 1}</span>
            <span className={`min-w-0 truncate whitespace-pre ${TONE_CLASS[line.tone]}`}>{line.text === '' ? '\u00a0' : line.text}</span>
          </div>
        ))}
      </div>
      {unavailable !== null && <p role="status" className="border-t border-border px-2 py-1.5 type-hint normal-case tracking-normal text-muted-foreground">{unavailable}</p>}
    </section>
  );
}
