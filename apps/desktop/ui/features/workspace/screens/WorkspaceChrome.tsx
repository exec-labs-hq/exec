import type { ReactNode } from 'react';

export interface WorkspaceChromeProps {
  isLive: boolean;
  hasActiveThread: boolean;
  hasWorkspaceSplit: boolean;
  renderTabStrip: () => ReactNode;
  renderPlanWorkStrip: () => ReactNode;
  renderOrchestrationStrip: () => ReactNode;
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
}: WorkspaceChromeProps): React.JSX.Element | null {
  if (!isLive || !hasActiveThread || hasWorkspaceSplit) return null;

  return (
    <>
      {renderTabStrip()}
      {renderPlanWorkStrip()}
      {renderOrchestrationStrip()}
    </>
  );
}
