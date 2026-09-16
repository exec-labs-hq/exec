import type { ReactNode } from 'react';

interface WorkspaceRailChangesBranchProps {
  showingReview: boolean;
  review: ReactNode;
  files: ReactNode;
  actions: ReactNode;
}

/** The Changes destination chooses its file list or AI review without unmounting its action bar. */
export function WorkspaceRailChangesBranch({ showingReview, review, files, actions }: WorkspaceRailChangesBranchProps): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showingReview ? <div className="min-h-0 flex-1 overflow-y-auto">{review}</div> : files}
      {actions}
    </div>
  );
}
