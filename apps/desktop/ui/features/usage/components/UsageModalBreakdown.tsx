import { SettingsSegmented } from '../../settings/primitives/public.js';
import { BREAKDOWN_OPTIONS, METRIC_OPTIONS, type UsageBreakdownKind } from '../model/usage-modal.js';
import type { UsageMetric, UsageOverview, UsageScope } from '../model/view.js';
import { UsageDailyChart } from './UsageDailyChart.js';
import { UsageHarnessList } from './UsageHarnessList.js';
import { UsageModelList } from './UsageModelList.js';
import { UsageProjectList } from './UsageProjectList.js';

export function UsageModalBreakdown({
  breakdownKind,
  headingId,
  loading,
  metric,
  onMetricChange,
  onProjectSelect,
  onBreakdownKindChange,
  overview,
  scope,
}: {
  breakdownKind: UsageBreakdownKind;
  headingId: string;
  loading: boolean;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
  onProjectSelect?: (projectId: string) => void;
  onBreakdownKindChange: (kind: UsageBreakdownKind) => void;
  overview: UsageOverview;
  scope: UsageScope;
}): React.JSX.Element {
  const projectScoped = scope.kind === 'project';
  return (
    <>
      <section aria-labelledby={`${headingId}-daily`}>
        <div className="flex items-center justify-between gap-3">
          <h2 id={`${headingId}-daily`} className="type-caption font-medium text-foreground">Daily usage</h2>
          <SettingsSegmented value={metric} options={METRIC_OPTIONS} onChange={onMetricChange} ariaLabel="Daily usage metric" />
        </div>
        <div className="mt-2 rounded-card border border-border bg-muted/20 px-3.5 py-1">
          <UsageDailyChart points={overview.daily} metric={metric} harnesses={overview.harnesses} height={135} loading={loading} />
        </div>
      </section>
      <section aria-labelledby={`${headingId}-breakdown`}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 id={`${headingId}-breakdown`} className="type-caption font-medium text-foreground">{projectScoped ? 'Harness breakdown' : 'Breakdown'}</h2>
            <p className="type-micro text-muted-foreground">
              {projectScoped ? 'Coding harness distribution' : breakdownKind === 'projects' ? 'Repository totals' : breakdownKind === 'harnesses' ? 'Active coding harnesses' : 'AI model distribution'}
            </p>
          </div>
          {!projectScoped && <SettingsSegmented value={breakdownKind} options={BREAKDOWN_OPTIONS} onChange={onBreakdownKindChange} ariaLabel="Breakdown view" />}
        </div>
        <div className="mt-2 rounded-card border border-border bg-muted/20 px-2 py-2">
          <div className="max-h-[176px] overflow-y-auto">
            {projectScoped || breakdownKind === 'harnesses' ? (
              <UsageHarnessList harnesses={overview.harnesses} metric={metric} emptyCopy={projectScoped ? 'No harness usage in this project.' : 'No harness usage in this period.'} loading={loading} />
            ) : breakdownKind === 'models' ? (
              <UsageModelList models={overview.models} emptyCopy="No AI model usage in this period." loading={loading} />
            ) : (
              <UsageProjectList projects={overview.projects} onProjectSelect={onProjectSelect} emptyCopy="No project usage in this period." entityLabel="Project" loading={loading} />
            )}
          </div>
        </div>
      </section>
    </>
  );
}
