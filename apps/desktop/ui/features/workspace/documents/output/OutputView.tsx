/**
 * Read-only viewer for transcript content opened from a tool call.
 *
 * The transcript shows the first few lines of a payload; this is where the whole
 * thing lives. Large payloads are held in the artifact store rather than the
 * ledger, so they are streamed in bounded ranges instead of being materialised
 * whole: opening a 400MB tool result must cost the same as opening a 4KB one.
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Check as CheckGlyph, Copy as CopyGlyph } from 'lucide-react';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';

import { readHarnessArtifactRange } from '../../../../platform/tauri/harness/artifacts.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import { decodeBase64Text, formatByteCount } from '../../../conversations/transcript/public.js';
import type { OutputWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

/** One page of a streamed artifact. Matches the transcript's inline budget. */
const RANGE_BYTES = 64 * 1024;

export interface OutputViewProps {
  tab: OutputWorkspaceTab;
  bottomInset: number;
}

export function OutputView({ tab, bottomInset }: OutputViewProps): React.JSX.Element {
  const [streamed, setStreamed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Offset is not state: advancing it must never schedule a render on its own.
  const offset = useRef(0);

  const artifactId = tab.artifactId;

  useEffect(() => {
    offset.current = 0;
    setStreamed(null);
    setComplete(false);
    setError(null);
  }, [tab.id]);

  useEffect(() => {
    if (artifactId === null) return;
    let cancelled = false;
    setLoading(true);
    readHarnessArtifactRange(artifactId, 0, RANGE_BYTES)
      .then((range) => {
        if (cancelled) return;
        offset.current = range.offset + range.byteCount;
        setStreamed(decodeBase64Text(range.dataBase64));
        setComplete(offset.current >= range.totalBytes);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [artifactId, tab.id]);

  const loadMore = async (): Promise<void> => {
    if (artifactId === null || loading || complete) return;
    setLoading(true);
    try {
      const range = await readHarnessArtifactRange(artifactId, offset.current, RANGE_BYTES);
      // Trust the server's own accounting rather than the decoded length: one
      // byte is not one character once the payload stops being ASCII.
      offset.current = range.offset + range.byteCount;
      const text = decodeBase64Text(range.dataBase64);
      setStreamed((current) => (current ?? '') + text);
      setComplete(range.byteCount === 0 || offset.current >= range.totalBytes);
    } catch (cause: unknown) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  };

  const body = tab.body ?? streamed;
  const size = formatByteCount(tab.byteCount);
  const lines = body ? body.split('\n') : [];
  const lineCount = lines.length;

  const handleCopy = async (): Promise<void> => {
    if (!body) return;
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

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
        {body && (
          <button
            type="button"
            onClick={() => { void handleCopy(); }}
            className="flex items-center gap-1 rounded-sm px-2 py-1 text-[11.5px] text-muted-foreground transition-colors interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title="Copy content to clipboard"
            aria-label="Copy content"
          >
            {copied ? (
              <>
                <CheckGlyph size={13} className="text-primary" />
                <span className="text-primary font-medium">Copied</span>
              </>
            ) : (
              <>
                <CopyGlyph size={13} />
                <span>Copy</span>
              </>
            )}
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-3">
        {error !== null ? (
          <div className="flex h-full min-h-[200px] items-center justify-center text-center p-6">
            <p className="type-caption text-danger" role="alert">{error}</p>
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
        ) : lineCount <= 3000 ? (
          <div className="flex w-full min-w-0 flex-col font-mono text-[12.5px] leading-relaxed">
            {lines.map((line, idx) => (
              <div key={idx} className="flex w-full min-w-0 group interactive-surface ">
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
        {body !== null && !complete && artifactId !== null && (
          <Button
            label="Load more"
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
