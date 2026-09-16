import { Skeleton } from '@astryxdesign/core/Skeleton';

import type { UsageProject } from '../model/view.js';
import { formatUsageTokens } from '../lib/formatters.js';
import { UsageCostValue } from './UsageCostValue.js';

const ROW_GRID = 'grid grid-cols-[minmax(0,1fr)_72px_104px] gap-3 px-2';

function harnessSummary(harnesses: readonly string[]): string {
  if (harnesses.length === 0) return 'No harness data';
  const visible = harnesses.slice(0, 3).join(' · ');
  return harnesses.length > 3 ? `${visible} +${harnesses.length - 3}` : visible;
}

function ProjectRow({ project, onSelect }: { project: UsageProject; onSelect?: (projectId: string) => void }): React.JSX.Element {
  const content = (
    <>
      <div className="min-w-0">
        <p className="truncate type-caption font-medium text-foreground">{project.name}</p>
        <p className="mt-0.5 truncate type-micro text-muted-foreground" title={project.description ?? harnessSummary(project.harnesses)}>{project.description ?? harnessSummary(project.harnesses)}</p>
      </div>
      <span className="shrink-0 text-right type-caption tabular-nums text-muted-foreground">{formatUsageTokens(project.tokens.totalTokens)}</span>
      <UsageCostValue cost={project.cost} className="shrink-0 text-right" />
    </>
  );
  const className = ROW_GRID + ' items-center py-2 text-left '
    + (onSelect ? 'w-full rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring' : '');
  return onSelect
    ? <button type="button" onClick={() => onSelect(project.id)} className={className}>{content}</button>
    : <div className={className}>{content}</div>;
}

export function UsageProjectListSkeleton({ count = 3, entityLabel = 'Project' }: { count?: number; entityLabel?: string }): React.JSX.Element {
  return (
    <div role="status" aria-label={`Loading ${entityLabel.toLowerCase()}s`}>
      <span className="sr-only">Loading {entityLabel.toLowerCase()}s…</span>
      <div className={`${ROW_GRID} pb-1.5 type-hint normal-case tracking-normal text-muted-foreground`}><span>{entityLabel}</span><span className="text-right">Tokens</span><span className="text-right">Cost</span></div>
      <div className="divide-y divide-border/20">
        {Array.from({ length: count }).map((_, index) => (
          <div key={index} className={`${ROW_GRID} items-center py-2.5`}>
            <div className="min-w-0 space-y-1.5">
              <Skeleton width={index === 0 ? 120 : index === 1 ? 95 : 135} height={13} radius={1} index={index} />
              <Skeleton width={index === 0 ? 160 : index === 1 ? 110 : 140} height={10} radius={1} index={index + 1} />
            </div>
            <div className="flex justify-end"><Skeleton width={54} height={13} radius={1} index={index + 1} /></div>
            <div className="flex justify-end"><Skeleton width={42} height={13} radius={1} index={index + 2} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function UsageProjectList({
  projects,
  onProjectSelect,
  emptyCopy = 'No project usage in this period.',
  entityLabel = 'Project',
  loading = false,
}: {
  projects: readonly UsageProject[];
  onProjectSelect?: (projectId: string) => void;
  emptyCopy?: string;
  entityLabel?: 'Project' | 'Harness';
  loading?: boolean;
}): React.JSX.Element {
  if (loading) return <UsageProjectListSkeleton entityLabel={entityLabel} />;
  if (projects.length === 0) return <div className="px-2 py-3 type-caption text-muted-foreground">{emptyCopy}</div>;
  return (
    <div role="list" aria-label={`Usage by ${entityLabel.toLowerCase()}`}>
      <div className={`${ROW_GRID} pb-1.5 type-hint normal-case tracking-normal text-muted-foreground`}><span>{entityLabel}</span><span className="text-right">Tokens</span><span className="text-right">Cost</span></div>
      {projects.map((project) => <ProjectRow key={project.id} project={project} onSelect={onProjectSelect} />)}
    </div>
  );
}
