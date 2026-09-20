import type { ReactNode } from 'react';
import type { GoalBoardGoal } from '../model/goal-board.js';
import type { GoalTabRun } from '../model/goal-tab.js';

/** The workspace owns Git lifecycle and renders its existing Changes surface here. */
export function GoalTabChanges({
  goal,
  run,
  renderChanges,
}: {
  goal: GoalBoardGoal;
  run: GoalTabRun | null;
  renderChanges?: (context: { goal: GoalBoardGoal; run: GoalTabRun | null }) => ReactNode;
}): React.JSX.Element {
  if (renderChanges) return <>{renderChanges({ goal, run })}</>;
  if (!run) {
    return <p className="px-3 py-5 text-[12.5px] text-muted-foreground">Choose a Run to inspect its changes.</p>;
  }
  return <p className="px-3 py-5 text-[12.5px] text-muted-foreground">Changes are unavailable in this workspace.</p>;
}
