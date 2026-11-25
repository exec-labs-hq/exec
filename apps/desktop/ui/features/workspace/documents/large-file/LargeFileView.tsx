import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { showErrorToast } from '../../../../components/toast.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import {
  readWorkspaceFileRange,
  searchLargeWorkspaceFile,
} from '../../../../platform/tauri/files/content.js';
import { openWorkspacePathExternal, revealWorkspacePath } from '../../../../platform/tauri/files/system.js';
import type { FileChunk } from '../../../../entities/workspace/model/files.js';
import type { FileMetadata } from '../../../../entities/workspace/model/file-metadata.js';

const CHUNK_BYTES = 512 * 1024;

export interface LargeFileViewProps {
  metadata: FileMetadata;
}

export function LargeFileView({ metadata }: LargeFileViewProps): React.JSX.Element {
  const [chunk, setChunk] = useState<FileChunk | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Array<{ offset: number; preview: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [searching, setSearching] = useState(false);

  const load = (offset: number, remember = false): void => {
    setError(null);
    setLoading(true);
    void readWorkspaceFileRange(metadata.path, offset, CHUNK_BYTES)
      .then((next) => {
        if (remember && chunk) setHistory((values) => [...values.slice(-99), chunk.offset]);
        setChunk(next);
      })
      .catch((reason: unknown) => setError(errorMessage(reason, "Couldn't load this file. Try again.")))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(0); }, [metadata.path]);

  const search = (): void => {
    if (!query.trim()) return;
    setSearching(true);
    void searchLargeWorkspaceFile(metadata.path, query.trim())
      .then((page) => setMatches(page.matches))
      .catch((reason: unknown) => setError(errorMessage(reason, "Couldn't search this file. Try again.")))
      .finally(() => setSearching(false));
  };

  return (
    <VStack gap={0} height="100%">
      <div className="border-b border-border px-3 py-2">
        <HStack gap={2} vAlign="end">
          <div className="min-w-0 flex-1"><TextInput label="Search in file" value={query} onChange={setQuery} placeholder="Search bounded file chunks" /></div>
          <Button label="Search" size="sm" variant="secondary" isLoading={searching} isDisabled={searching} onClick={search} />
          <Button label="Open externally" size="sm" variant="ghost" onClick={() => void openWorkspacePathExternal(metadata.path).catch(() => { showErrorToast("Couldn't open file in default app. Try again.", 'file:open-external'); })} />
        </HStack>
        <p className="mt-2 text-[11px] text-muted-foreground">
          {[
            'Read-only large file',
            `${(metadata.size / 1024 / 1024).toFixed(1)} MiB`,
            chunk ? `Bytes ${chunk.offset.toLocaleString()}–${chunk.nextOffset.toLocaleString()}` : null,
          ]
            .filter(Boolean)
            .join(' - ')}
        </p>
      </div>
      {error && <ErrorNotice title={error} onDismiss={() => setError(null)} />}
      {matches.length > 0 && (
        <div className="max-h-36 overflow-auto border-b border-border" aria-label="Search results">
          {matches.map((match) => <button key={match.offset} type="button" className="block w-full border-b border-border/50 px-3 py-1.5 text-left text-[11px] interactive-surface" onClick={() => load(match.offset, true)}><span className="mr-2 text-muted-foreground">{match.offset}</span>{match.preview}</button>)}
        </div>
      )}
      {chunk ? (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[12px] leading-5" tabIndex={0}>{chunk.content}</pre>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center p-3">
          {loading ? (
            <LoadingIndicator label="Loading file content" className="font-mono text-[12px] text-muted-foreground" />
          ) : (
            <p className="type-caption text-muted-foreground">File preview unavailable.</p>
          )}
        </div>
      )}
      <div className="flex items-center justify-between border-t border-border px-3 py-2">
        <Button label="Previous chunk" size="sm" variant="ghost" isDisabled={history.length === 0 || loading} onClick={() => {
          const previous = history.at(-1); if (previous === undefined) return;
          setHistory((values) => values.slice(0, -1)); load(previous);
        }} />
        <HStack gap={1}>
          <Button label="Reveal in Finder" size="sm" variant="ghost" onClick={() => void revealWorkspacePath(metadata.path).catch(() => { showErrorToast("Couldn't reveal file in Finder. Try again.", 'file:reveal'); })} />
          <Button label="Next chunk" size="sm" variant="secondary" isLoading={loading} isDisabled={!chunk || chunk.eof || loading} onClick={() => chunk && load(chunk.nextOffset, true)} />
        </HStack>
      </div>
    </VStack>
  );
}
