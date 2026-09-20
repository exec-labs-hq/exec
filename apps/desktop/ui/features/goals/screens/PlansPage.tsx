import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useRef, useState } from 'react';

import { HarnessIcon, useReadyHarnesses } from '../../agents/public.js';
import { GoalBoard } from '../board/GoalBoard.js';
import { PlanList } from '../list/PlanList.js';
import type { LocalGoalBoardItem } from '../model/goal-board.js';
import type { GoalBoardScope } from '../runtime/useGoalBoard.js';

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
  const [goalScope, setGoalScope] = useState<GoalBoardScope>('mine');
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
          : <>
            <GoalBoardScopeToggle value={goalScope} onChange={setGoalScope} />
            {goalScope === 'mine' && repositories.length > 0 && <GoalRepositorySelect options={repositories} value={goalRepositoryId} onChange={setGoalRepositoryId} />}
          </>}
      </div>
    </header>
    {view === 'list'
      ? <PlanList query={query} {...shared} />
      : <GoalBoard repositoryId={goalRepositoryId} scope={goalScope} organizationId={organizationId} currentUserId={currentUserId} onOpenGoal={onOpenGoal} onContinueRun={onContinueGoalRun} onError={onGoalBoardError} onOpenPlan={onOpenPlan} />}
  </div>;
}

function GoalRepositorySelect({ options, value, onChange }: { options: readonly { id: string; name: string }[]; value: string | null; onChange: (value: string) => void }): React.JSX.Element {
  return <div className="quiet-selector"><Selector label="Repository" isLabelHidden size="sm" value={value ?? ''} onChange={onChange} options={options.map((option) => ({ value: option.id, label: option.name }))} /></div>;
}

function GoalBoardScopeToggle({ value, onChange }: { value: GoalBoardScope; onChange: (value: GoalBoardScope) => void }): React.JSX.Element {
  const values: readonly GoalBoardScope[] = ['mine', 'team'];
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  return <div role="radiogroup" aria-label="Goal board scope" className="relative grid h-7 w-28 grid-cols-2 items-center rounded-sm border border-border bg-muted/40 p-0.5">
    <span aria-hidden="true" className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/2)] rounded-sm bg-card transition-transform duration-(--duration-segment) ease-emphasized" style={{ transform: `translateX(${values.indexOf(value) * 100}%)` }} />
    {values.map((option, index) => <button
      key={option}
      ref={(element) => { refs.current[index] = element; }}
      type="button"
      role="radio"
      aria-checked={value === option}
      tabIndex={value === option ? 0 : -1}
      onClick={() => onChange(option)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const next = values[(index + (event.key === 'ArrowLeft' ? values.length - 1 : 1)) % values.length]!;
        onChange(next);
        refs.current[values.indexOf(next)]?.focus();
      }}
      className={`relative z-10 flex h-6 items-center justify-center rounded-sm type-micro font-medium transition-colors duration-(--duration-segment) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 ${value === option ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
    >
      {option === 'mine' ? 'Mine' : 'Team'}
    </button>)}
  </div>;
}
