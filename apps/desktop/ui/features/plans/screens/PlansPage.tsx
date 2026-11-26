import { Selector } from '@astryxdesign/core/Selector';
import { useState } from 'react';

import { PlanBoard } from '../plan-board/PlanBoard.js';
import type { PlanRouteTarget } from '../model/route.js';
import type { PlanFileTarget } from '../workspace/useOpenPlanInWorkspace.js';

export function PlansPage({
  repositories,
  activeRepositoryId,
  target,
  onOpenChat,
  onOpenPlanFile,
}: {
  repositories: readonly { id: string; name: string }[];
  activeRepositoryId: string | null;
  target?: PlanRouteTarget;
  /** Opens the chat that created a plan. */
  onOpenChat: (threadId: string) => void;
  /** Opens a plan file in the center pane of the chat whose worktree holds it. */
  onOpenPlanFile: (target: PlanFileTarget, isCurrent?: () => boolean) => Promise<void>;
}): React.JSX.Element {
  const linkedRepositoryId = target && repositories.some(({ id }) => id === target.repositoryId)
    ? target.repositoryId
    : null;
  const preferredRepositoryId = linkedRepositoryId ?? activeRepositoryId ?? repositories[0]?.id ?? null;
  const [selectedRepositoryId, selectRepository] = useState<string | null>(null);
  const repositoryId = repositories.find(({ id }) => id === selectedRepositoryId)?.id ?? preferredRepositoryId;

  return <div className="flex h-full min-h-0 flex-col bg-background">
    <header className="flex min-h-[58px] shrink-0 items-center gap-4 border-b border-border px-5 py-2.5">
      <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-[-0.02em] text-foreground">Plans</h1>
      {repositories.length > 0 && (
        <div className="quiet-selector">
          <Selector
            label="Repository"
            isLabelHidden
            size="sm"
            value={repositoryId ?? ''}
            onChange={selectRepository}
            options={repositories.map((repository) => ({ value: repository.id, label: repository.name }))}
          />
        </div>
      )}
    </header>
    <PlanBoard key={repositoryId} repositoryId={repositoryId}
      initialFolder={selectedRepositoryId === null && linkedRepositoryId !== null ? target?.folder : undefined}
      onOpenChat={onOpenChat} onOpenPlanFile={onOpenPlanFile} />
  </div>;
}
