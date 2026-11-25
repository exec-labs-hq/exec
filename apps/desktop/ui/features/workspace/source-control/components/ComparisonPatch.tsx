import { useEffect, useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { getGitWorkspaceCommitDiff } from '../../../../platform/tauri/git/source-control.js';
import { sourceControlError } from '../model/error-copy.js';
import { Action, UnifiedDiffView } from './SourceControlControls.js';

export function ComparisonPatch({
  rootPath,
  path,
  headOid,
  baseOid,
  onClose,
}: {
  rootPath: string;
  path: string;
  headOid: string;
  baseOid: string;
  onClose: () => void;
}): React.JSX.Element {
  const [patch, setPatch] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void getGitWorkspaceCommitDiff(rootPath, headOid, path, baseOid).then(
      (value) => {
        if (active) setPatch(value);
      },
      (reason) => {
        if (active) setError(sourceControlError(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [rootPath, path, headOid, baseOid]);
  return (
    <section
      className="mt-2.5 overflow-hidden rounded-card border border-border bg-card shadow-inset-hairline"
      aria-label="Committed branch comparison patch"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-2.5 py-1.5">
        <p className="min-w-0 truncate font-mono type-micro text-foreground" title={path}>
          {path}
        </p>
        <Action onClick={onClose}>Close patch</Action>
      </div>
      {error ? (
        <>
          <ErrorNotice title="Couldn't load the comparison patch" description={error} />
          <p className="px-2.5 py-3 text-xs text-muted-foreground">Unavailable</p>
        </>
      ) : patch === null ? (
        <p role="status" className="px-2.5 py-3 text-xs text-muted-foreground">
          Loading patch...
        </p>
      ) : (
        <UnifiedDiffView patch={patch} />
      )}
    </section>
  );
}
