import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useMemo, useState } from 'react';

import { HarnessIcon, useReadyHarnesses } from '../../agents/public.js';
import { PlanBoard } from '../board/PlanBoard.js';
import { PlanList } from '../list/PlanList.js';
import { useCadence } from '../provider/CadenceContext.js';

export type PlansView = 'list' | 'board';

/** The organization Plan library. View and filter state remain local to the page. */
export function PlansPage({ initialView, unavailablePlanIds, onOpenPlan }: {
  initialView: PlansView;
  unavailablePlanIds: ReadonlySet<string>;
  onOpenPlan: (planId: string) => void;
}): React.JSX.Element {
  const { plans } = useCadence();
  const [view, setView] = useState<PlansView>(initialView);
  const [query, setQuery] = useState('');
  const [repositoryId, setRepositoryId] = useState('all');
  useEffect(() => setView(initialView), [initialView]);
  const repositoryOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const plan of plans) if (!byId.has(plan.cloudRepositoryId)) byId.set(plan.cloudRepositoryId, plan.repositoryName || 'Repository');
    return [...byId.entries()].map(([id, name]) => ({ id, name })).sort((left, right) => left.name.localeCompare(right.name));
  }, [plans]);
  useEffect(() => {
    if (repositoryId !== 'all' && !repositoryOptions.some((option) => option.id === repositoryId)) setRepositoryId('all');
  }, [repositoryOptions, repositoryId]);
  const { items } = useReadyHarnesses();
  const shared = {
    unavailablePlanIds,
    defaultHarnessId: items[0]?.harnessId ?? 'codex',
    renderHarnessIcon: ({ harnessId, label, size }: { harnessId: string; label: string; size?: 'sm' | 'md' | 'lg' }) => <HarnessIcon harnessId={harnessId} label={label} size={size} />,
    onOpenPlan,
  };
  return <div className="flex h-full min-h-0 flex-col bg-background">
    <header className="flex min-h-[58px] shrink-0 items-center gap-4 border-b border-border px-5 py-2.5">
      <div className="min-w-0 flex-1"><h1 className="truncate text-[17px] font-semibold tracking-[-0.02em] text-foreground">Plans</h1></div>
      <div className="flex shrink-0 items-center gap-2">
        {view === 'list' ? <TextInput label="Search plans" isLabelHidden size="sm" value={query} placeholder="Search plans" onChange={setQuery} width={180} /> : <RepositorySelect options={repositoryOptions} value={repositoryId} onChange={setRepositoryId} />}
        <SegmentedControl label="Plan view" size="sm" value={view} onChange={(next) => setView(next as PlansView)}><SegmentedControlItem value="board" label="Board" /><SegmentedControlItem value="list" label="List" /></SegmentedControl>
      </div>
    </header>
    {view === 'list' ? <PlanList query={query} {...shared} /> : <PlanBoard repositoryId={repositoryId} {...shared} />}
  </div>;
}

function RepositorySelect({ options, value, onChange }: { options: Array<{ id: string; name: string }>; value: string; onChange: (value: string) => void }): React.JSX.Element {
  return <div className="quiet-selector"><Selector label="Filter by Project" isLabelHidden size="sm" value={value} onChange={onChange} options={[{ value: 'all', label: 'All Projects' }, ...options.map((option) => ({ value: option.id, label: option.name }))]} /></div>;
}
