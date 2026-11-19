import { GitCompareArrows } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { getGitWorkspaceComparison } from '../../../../platform/tauri/git/source-control.js';
import type { GitBranchComparison } from '../../../../platform/tauri/git/source-control-types.js';
import { sourceControlError } from '../model/error-copy.js';
import { ComparisonPatch } from './ComparisonPatch.js';
import { DetailsSection, Submit, compactInputClass } from './SourceControlControls.js';

function statusTextTone(status: string): string {
  switch (status) {
    case 'A':
      return 'text-success';
    case 'D':
    case 'U':
      return 'text-danger';
    case 'R':
      return 'text-primary';
    default:
      return 'text-warning';
  }
}

export function BranchComparison({
  rootPath,
  open,
  onToggle,
}: {
  rootPath: string;
  open?: boolean;
  onToggle?: () => void;
}): React.JSX.Element {
  const [base, setBase] = useState('');
  const [result, setResult] = useState<GitBranchComparison | null>(null);
  const [comparedBase, setComparedBase] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const flight = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const compare = async () => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    setSelected(null);
    try {
      const next = await getGitWorkspaceComparison(rootPath, base.trim());
      if (live.current) {
        setResult(next);
        setComparedBase(base.trim());
      }
    } catch (reason) {
      if (live.current) setError(sourceControlError(reason));
    } finally {
      flight.current = false;
      if (live.current) setBusy(false);
    }
  };
  return (
    <DetailsSection title="Compare with a branch" open={open} onToggle={onToggle}>
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          void compare();
        }}
      >
        <input
          aria-label="Comparison base"
          placeholder="Base branch..."
          value={base}
          onChange={(event) => setBase(event.target.value.slice(0, 240))}
          disabled={busy}
          className={compactInputClass}
        />
        <Submit
          label="Compare committed changes"
          icon={GitCompareArrows}
          disabled={busy || !base.trim()}
        />
      </form>
      {error && (
        <div className="mt-2">
          <ErrorNotice title="Couldn't compare these branches" description={error} />
        </div>
      )}
      {result && (
        <div className="mt-2">
          <p className="mb-1.5 truncate rounded-compact-control bg-muted/50 px-2 py-1 font-mono type-micro text-muted-foreground">
            {comparedBase} · {result.mergeBase.slice(0, 7)} → {result.headOid.slice(0, 7)}
          </p>
          {!result.files.length ? (
            <p className="py-1 text-xs text-muted-foreground">No committed changes from this base.</p>
          ) : (
            <div className="-mx-1 flex flex-col">
              {result.files.map((file) => {
                const active = selected === file.path;
                return (
                  <div
                    key={file.path}
                    className={`flex h-6 items-center gap-1.5 rounded-compact-control px-1.5 text-xs ${
                      active ? 'bg-accent/70 text-foreground' : 'text-foreground/90 interactive-surface'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={busy}
                      title={`${file.path} (+${file.additions} -${file.deletions})`}
                      onClick={() => setSelected(file.path)}
                      className="min-w-0 flex-1 cursor-pointer truncate text-left text-xs text-foreground outline-none focus-visible:underline disabled:pointer-events-none disabled:opacity-45"
                    >
                      {file.path}
                    </button>
                    <span className={`w-3.5 shrink-0 text-right font-mono type-mono font-medium ${statusTextTone(file.status)}`}>
                      {file.status}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
          {selected && (
            <ComparisonPatch
              key={`${result.headOid}:${result.mergeBase}:${selected}`}
              rootPath={rootPath}
              path={selected}
              headOid={result.headOid}
              baseOid={result.mergeBase}
              onClose={() => setSelected(null)}
            />
          )}
        </div>
      )}
    </DetailsSection>
  );
}
