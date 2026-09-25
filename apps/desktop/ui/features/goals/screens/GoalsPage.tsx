import { Selector } from '@astryxdesign/core/Selector';
import { useEffect, useState } from 'react';

import { GoalBoard } from '../board/GoalBoard.js';
import type { LocalGoalBoardItem } from '../model/goal-board.js';

export function GoalsPage({
  repositories,
  activeRepositoryId,
  organizationId,
  currentUserId,
  onOpenGoal,
  onContinueGoalRun,
  onGoalBoardError,
}: {
  repositories: readonly { id: string; name: string }[];
  activeRepositoryId: string | null;
  organizationId: string | null;
  currentUserId: string | null;
  onOpenGoal: (item: LocalGoalBoardItem, initialView?: 'runs' | 'changes') => void;
  onContinueGoalRun: (run: { id: string; threadId: string }) => Promise<void>;
  onGoalBoardError: (error: unknown) => void;
}): React.JSX.Element {
  const preferredRepositoryId = activeRepositoryId ?? repositories[0]?.id ?? null;
  const [repositoryId, setRepositoryId] = useState<string | null>(preferredRepositoryId);

  useEffect(() => {
    setRepositoryId((current) => current && repositories.some((repository) => repository.id === current)
      ? current
      : preferredRepositoryId);
  }, [preferredRepositoryId, repositories]);

  return <div className="flex h-full min-h-0 flex-col bg-background">
    <header className="flex min-h-[58px] shrink-0 items-center gap-4 border-b border-border px-5 py-2.5">
      <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-[-0.02em] text-foreground">Goals</h1>
      {repositories.length > 0 && (
        <div className="quiet-selector">
          <Selector
            label="Repository"
            isLabelHidden
            size="sm"
            value={repositoryId ?? ''}
            onChange={setRepositoryId}
            options={repositories.map((repository) => ({ value: repository.id, label: repository.name }))}
          />
        </div>
      )}
    </header>
    <GoalBoard
      repositoryId={repositoryId}
      scope="mine"
      organizationId={organizationId}
      currentUserId={currentUserId}
      onOpenGoal={onOpenGoal}
      onContinueRun={onContinueGoalRun}
      onError={onGoalBoardError}
    />
  </div>;
}
