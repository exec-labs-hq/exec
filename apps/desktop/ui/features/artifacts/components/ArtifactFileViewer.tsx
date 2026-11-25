import { useEffect, useState } from 'react';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';

interface ArtifactFileViewerProps {
  folder: string;
  path: string;
  readFile: (path: string) => Promise<string>;
  onClose: () => void;
}

/** Read-only source of one artifact file, loaded on demand rather than shipped with every open. */
export function ArtifactFileViewer({ folder, path, readFile, onClose }: ArtifactFileViewerProps): React.JSX.Element {
  const [state, setState] = useState<{ path: string; content: string | null; failed: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    readFile(path).then(
      (content) => !cancelled && setState({ path, content, failed: false }),
      () => !cancelled && setState({ path, content: null, failed: true }),
    );
    return () => {
      cancelled = true;
    };
  }, [path, readFile]);

  const current = state?.path === path ? state : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="flex h-7 shrink-0 items-center justify-between border-b border-border px-3">
        <span className="truncate type-mono text-muted-foreground">{folder}/{path}</span>
        <button
          type="button"
          onClick={onClose}
          className="h-5 rounded-sm px-1.5 type-button text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          Back to preview
        </button>
      </div>
      {!current && <div className="p-3"><LoadingIndicator label={`Loading ${path}`} labelClassName="type-caption text-muted-foreground" /></div>}
      {current?.failed && (
        <>
          <ErrorNotice title="This file could not be read." />
          <p className="p-3 type-caption text-muted-foreground">Preview unavailable.</p>
        </>
      )}
      {current && !current.failed && (
        <pre aria-label={`Source of ${path}`} className="min-h-0 flex-1 overflow-auto p-3 type-mono text-foreground">
          <code>{current.content}</code>
        </pre>
      )}
    </div>
  );
}
