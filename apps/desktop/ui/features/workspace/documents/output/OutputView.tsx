/**
 * Read-only viewer for transcript content opened from a tool call.
 *
 * The transcript shows the first few lines of a payload; this is where the whole
 * thing lives. Large payloads are held in the artifact store rather than the
 * ledger, so they are streamed in bounded ranges instead of being materialised
 * whole: opening a 400MB tool result must cost the same as opening a 4KB one.
 */
import { useMemo } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Check as CheckGlyph, Copy as CopyGlyph } from 'lucide-react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';

import { formatByteCount, useOutputCopy } from '../../../conversations/transcript/public.js';
import type { OutputWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

import { useOutputContent } from './useOutputContent.js';

export interface OutputViewProps {
  tab: OutputWorkspaceTab;
  bottomInset: number;
}

export function OutputView({ tab, bottomInset }: OutputViewProps): React.JSX.Element {
  const { body, loading, complete, error, hasArtifacts, loadMore } = useOutputContent(tab);
  const sources = useMemo(() => tab.parts ?? [{ body: tab.body, artifactId: tab.artifactId }],
    [tab.parts, tab.body, tab.artifactId]);
  const copy = useOutputCopy(sources);
  const size = formatByteCount(tab.byteCount);
  const visibleBody = body?.trimEnd() ?? '';
  const lines = visibleBody ? visibleBody.split('\n') : [];
  const lineCount = lines.length;


  return (
    <div className="flex h-full min-h-0 flex-col bg-background" style={{ paddingBottom: bottomInset }}>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 bg-card/40">
        <span className="type-caption font-medium text-foreground truncate max-w-[280px] sm:max-w-[420px]">
          {tab.title}
        </span>
        {size && (
          <span className="rounded-compact-control bg-muted px-2 py-0.5 type-micro text-muted-foreground tabular-nums">
            {size}
          </span>
        )}
        {lineCount > 0 && (
          <span className="rounded-compact-control bg-muted px-2 py-0.5 type-micro text-muted-foreground tabular-nums">
            {lineCount} {lineCount === 1 ? 'line' : 'lines'}
          </span>
        )}
        <span className="ml-auto type-hint normal-case tracking-normal text-muted-foreground">Read only</span>
        {(tab.body !== '' || hasArtifacts) && (
          <button
            type="button"
            onClick={() => { void copy.copy(); }}
            disabled={copy.state === 'copying'} aria-busy={copy.state === 'copying'}
            className="flex items-center gap-1 rounded-sm px-2 py-1 text-[11.5px] text-muted-foreground transition-colors interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title="Copy content to clipboard"
            aria-label="Copy content"
          >
            {copy.state === 'copied' ? (
              <>
                <CheckGlyph size={13} className="text-primary" />
                <span className="text-primary font-medium">Copied</span>
              </>
            ) : (
              <>
                <CopyGlyph size={13} />
                <span>{copy.state === 'copying' ? 'Copying...' : 'Copy'}</span>
              </>
            )}
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3">
        {error !== null ? (
          <div className="flex h-full min-h-[200px] items-center justify-center text-center p-6">
            <ErrorNotice
              title={error}
              action={!complete && hasArtifacts ? { label: 'Try again', onClick: () => loadMore() } : undefined}
            />
            <p className="type-caption text-muted-foreground">Output unavailable.</p>
          </div>
        ) : body === null ? (
          loading ? (
            <div className="flex h-full min-h-[200px] items-center justify-center p-6">
              <LoadingIndicator label="Loading saved output" className="type-caption text-muted-foreground" />
            </div>
          ) : (
            <div className="flex h-full min-h-[200px] items-center justify-center text-center p-6">
              <p className="type-caption text-muted-foreground">This output is no longer available.</p>
            </div>
          )
        ) : visibleBody === '' ? (
          <p className="type-caption text-muted-foreground">This output is empty.</p>
        ) : lineCount <= 3000 ? (
          <div className="flex w-full min-w-0 flex-col font-mono text-[12.5px] leading-relaxed">
            {lines.map((line, idx) => (
              <div key={idx} className="flex w-full min-w-0">
                <span className="min-w-10 shrink-0 select-none pr-3 text-right text-muted-foreground/40 tabular-nums">
                  {idx + 1}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere] [word-break:break-word] text-foreground select-text">
                  {line || '\n'}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <pre className="w-full max-w-full min-w-0 font-mono text-[12.5px] leading-relaxed text-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere] [word-break:break-word] select-text">
            {body}
          </pre>
        )}
        {!complete && hasArtifacts && (
          <Button
            label={error ? 'Try again' : 'Load more'}
            size="sm"
            variant="ghost"
            isLoading={loading}
            isDisabled={loading}
            className="mt-2"
            onClick={() => { void loadMore(); }}
          />
        )}
      </div>
    </div>
  );
}
