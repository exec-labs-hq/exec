import type { ReactNode } from 'react';

export interface WorkspaceChromePlanBaseDrift {
  plannedCommit: string;
  currentCommit: string;
}

export interface WorkspaceChromeProps {
  isLive: boolean;
  hasActiveThread: boolean;
  hasWorkspaceSplit: boolean;
  renderTabStrip: () => ReactNode;
  renderPlanWorkStrip: () => ReactNode;
  renderOrchestrationStrip: () => ReactNode;
  planBaseDrift: WorkspaceChromePlanBaseDrift | null;
}

/**
 * The non-split workspace chrome composes root-owned leaf view models.
 * Render slots preserve each leaf's state boundary while this screen owns
 * their visibility and order above the workspace canvas.
 */
export function WorkspaceChrome({
  isLive,
  hasActiveThread,
  hasWorkspaceSplit,
  renderTabStrip,
  renderPlanWorkStrip,
  renderOrchestrationStrip,
  planBaseDrift,
}: WorkspaceChromeProps): React.JSX.Element | null {
  if (!isLive || !hasActiveThread || hasWorkspaceSplit) return null;

  return (
    <>
      {renderTabStrip()}
      {renderPlanWorkStrip()}
      {renderOrchestrationStrip()}
      {planBaseDrift && (
        <p className="shrink-0 border-b border-border px-3 py-1.5 type-caption text-muted-foreground">
          Base moved since this plan was written ({planBaseDrift.plannedCommit.slice(0, 7)} to {planBaseDrift.currentCommit.slice(0, 7)}).
        </p>
      )}
    </>
  );
}
