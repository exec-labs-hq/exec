import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useState } from 'react';

import { HarnessIcon, useReadyHarnesses } from '../../agents/public.js';
import { GoalBoard } from '../board/GoalBoard.js';
import { PlanList } from '../list/PlanList.js';
import type { LocalGoalBoardItem } from '../model/goal-board.js';

export type PlansView = 'list' | 'board';

/** The organization Plan library. View and filter state remain local to the page. */
export function PlansPage({
  initialView,
  unavailablePlanIds,
  onOpenPlan,
  repositories,
  activeRepositoryId,
  organizationId,
  currentUserId,
  onOpenGoal,
  onContinueGoalRun,
  onGoalBoardError,
}: {
  initialView: PlansView;
  unavailablePlanIds: ReadonlySet<string>;
  onOpenPlan: (planId: string) => void;
  repositories: readonly { id: string; name: string }[];
  activeRepositoryId: string | null;
  organizationId: string | null;
  currentUserId: string | null;
  onOpenGoal: (item: LocalGoalBoardItem, initialView?: 'runs' | 'changes') => void;
  onContinueGoalRun: (run: { id: string; threadId: string }) => Promise<void>;
  onGoalBoardError: (error: unknown) => void;
}): React.JSX.Element {
  const [view, setView] = useState<PlansView>(initialView);
  const [query, setQuery] = useState('');
  const preferredGoalRepositoryId = activeRepositoryId ?? repositories[0]?.id ?? null;
  const [goalRepositoryId, setGoalRepositoryId] = useState<string | null>(preferredGoalRepositoryId);
  useEffect(() => setView(initialView), [initialView]);
  useEffect(() => {
    setGoalRepositoryId((current) => current && repositories.some((repository) => repository.id === current)
      ? current
      : preferredGoalRepositoryId);
  }, [preferredGoalRepositoryId, repositories]);
  const { items } = useReadyHarnesses();
  const shared = {
    unavailablePlanIds,
    defaultHarnessId: items[0]?.harnessId ?? 'codex',
    renderHarnessIcon: ({ harnessId, label, size }: { harnessId: string; label: string; size?: 'sm' | 'md' | 'lg' }) => <HarnessIcon harnessId={harnessId} label={label} size={size} />,
    onOpenPlan,
  };
  return <div className="flex h-full min-h-0 flex-col bg-background">
    <header className="flex min-h-[58px] shrink-0 items-center gap-4 border-b border-border px-5 py-2.5">
      <div className="min-w-0 flex-1"><h1 className="truncate text-[17px] font-semibold tracking-[-0.02em] text-foreground">{view === 'board' ? 'Goals' : 'Plans'}</h1></div>
      <div className="flex shrink-0 items-center gap-2">
        {view === 'list'
          ? <TextInput label="Search plans" isLabelHidden size="sm" value={query} placeholder="Search plans" onChange={setQuery} width={180} />
          : repositories.length > 0 && <GoalRepositorySelect options={repositories} value={goalRepositoryId} onChange={setGoalRepositoryId} />}
      </div>
    </header>
    {view === 'list'
      ? <PlanList query={query} {...shared} />
      : <GoalBoard repositoryId={goalRepositoryId} scope="mine" organizationId={organizationId} currentUserId={currentUserId} onOpenGoal={onOpenGoal} onContinueRun={onContinueGoalRun} onError={onGoalBoardError} onOpenPlan={onOpenPlan} />}
  </div>;
}

function GoalRepositorySelect({ options, value, onChange }: { options: readonly { id: string; name: string }[]; value: string | null; onChange: (value: string) => void }): React.JSX.Element {
  return <div className="quiet-selector"><Selector label="Repository" isLabelHidden size="sm" value={value ?? ''} onChange={onChange} options={options.map((option) => ({ value: option.id, label: option.name }))} /></div>;
}
