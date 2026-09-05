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
import { LoadingIndicator } from '../../shared/LoadingIndicator.js';

import { readHarnessArtifactRange } from '../../shared/ipc.js';
import { errorMessage } from '../../shared/operations.js';
import { decodeBase64Text, formatByteCount } from '../turnlog/tool-presentation.js';
import type { OutputWorkspaceTab } from '../workspace-tabs.js';

/** One page of a streamed artifact. Matches the transcript's inline budget. */
const RANGE_BYTES = 64 * 1024;

export function OutputView({
  tab,
  bottomInset,
}: {
  tab: OutputWorkspaceTab;
  bottomInset: number;
}): React.JSX.Element {
  const [streamed, setStreamed] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ paddingBottom: bottomInset }}>
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3">
        <span className="type-caption font-medium text-foreground">{tab.title}</span>
        {size && <span className="type-hint tabular-nums normal-case tracking-normal text-muted-foreground">{size}</span>}
        <span className="ml-auto type-hint normal-case tracking-normal text-muted-foreground">Read only</span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {error !== null ? (
          <p className="type-caption text-danger" role="alert">{error}</p>
        ) : body === null ? (
          loading ? (
            <LoadingIndicator label="Loading saved output" className="type-caption text-muted-foreground" />
          ) : (
            <p className="type-caption text-muted-foreground">This output is no longer available.</p>
          )
        ) : (
          <pre className="type-mono text-foreground [word-break:break-word] whitespace-pre-wrap">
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
