import { useEffect, useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { getPullRequestFilePatch } from '../../../../platform/tauri/git/pull-requests.js';
import { sourceControlError } from '../model/error-copy.js';
import { usePullRequestProvider } from './PullRequestProvider.js';
import { reviewPatchLines } from '../model/patch-lines.js';

export function PullRequestPatch({
  rootPath,
  number,
  path,
  headOid,
  disabled,
  onSelect,
}: {
  rootPath: string;
  number: number;
  path: string;
  headOid: string;
  disabled: boolean;
  onSelect: (location: { line: number; side: 'LEFT' | 'RIGHT' }) => void;
}): React.JSX.Element {
  const { label, repositoryKey } = usePullRequestProvider();
  const [result, setResult] = useState<{ patch: string; tooLarge: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    if (!repositoryKey) {
      setError('Refresh this pull request before inspecting its changes.');
      return;
    }
    void getPullRequestFilePatch(rootPath, { number, path, headOid }, repositoryKey).then(
      (value) => {
        if (active) setResult(value);
      },
      (reason) => {
        if (active) setError(sourceControlError(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [rootPath, number, path, headOid, repositoryKey]);
  if (error) {
    return (
      <>
        <ErrorNotice title={`Couldn't load the ${label} patch`} description={error} />
        <p className="py-2 text-xs text-muted-foreground">Unavailable</p>
      </>
    );
  }
  if (!result) {
    return (
      <p role="status" className="py-2 text-xs text-muted-foreground">
        Loading {label} patch...
      </p>
    );
  }
  return (
    <div className="mt-2 overflow-hidden rounded-card border border-border bg-card shadow-inset-hairline">
      {result.tooLarge && (
        <p className="border-b border-border/70 bg-warning/10 px-2.5 py-1.5 text-xs text-warning">
          This patch is incomplete. Only displayed lines can be selected.
        </p>
      )}
      {!result.patch && (
        <p className="px-2.5 py-3 text-xs text-muted-foreground">No text patch is available for this file.</p>
      )}
      <div
        className="quiet-scrollbar max-h-80 overflow-auto py-1 font-mono type-mono"
        aria-label={`${label} patch for ${path}`}
      >
        {reviewPatchLines(result.patch).map((line) => {
          const number = line.side === 'LEFT' ? line.oldLine : line.newLine;
          const added = line.text.startsWith('+') && line.side === 'RIGHT';
          const removed = line.text.startsWith('-') && line.side === 'LEFT';
          const hunk = line.text.startsWith('@@');
          const isSelected = selected === line.key;
          if (line.side && number !== null && number > 0) {
            const baseTone = added
              ? 'bg-success/10 text-success'
              : removed
                ? 'bg-danger/10 text-danger'
                : 'text-foreground/85';
            const selectedTone = isSelected
              ? `ring-1 ring-inset ring-primary/60 bg-primary/15 ${added ? 'text-success' : removed ? 'text-danger' : 'text-foreground'}`
              : `${baseTone} interactive-surface`;
            return (
              <button
                key={line.key}
                type="button"
                disabled={disabled}
                aria-label={`Comment on ${line.side === 'LEFT' ? 'old' : 'new'} line ${number}`}
                aria-pressed={isSelected}
                className={`flex min-w-full cursor-pointer items-baseline gap-2 px-2.5 py-0.5 text-left font-mono type-mono leading-relaxed outline-none transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70 disabled:pointer-events-none disabled:cursor-default disabled:opacity-45 ${selectedTone}`}
                onClick={() => {
                  setSelected(line.key);
                  onSelect({ line: number, side: line.side! });
                }}
              >
                <span className="w-7 shrink-0 select-none text-right tabular-nums text-muted-foreground/70">
                  {number}
                </span>
                <span className="whitespace-pre">{line.text}</span>
              </button>
            );
          }
          return (
            <pre
              key={line.key}
              className={`min-w-full px-2.5 py-0.5 font-mono type-mono leading-relaxed whitespace-pre ${hunk ? 'bg-muted/60 text-muted-foreground' : 'text-muted-foreground'}`}
            >
              {line.text}
            </pre>
          );
        })}
      </div>
    </div>
  );
}
