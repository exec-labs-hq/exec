import { useId } from 'react';
import { Modal } from '../modals/Modal.js';
import { SettingsButton, SettingsSegmented } from '../settings/SettingsPrimitives.js';
import {
  UsageCostValue,
  UsageDailyChart,
  UsageMetricTiles,
  UsageProjectList,
  formatUsageTokens,
  usageCostDescription,
  usageCostStateLabel,
} from './UsagePrimitives.js';
import type { UsageMetric, UsageOverview, UsagePeriod, UsageScope } from './usage-model.js';

const PERIOD_OPTIONS: ReadonlyArray<{ value: UsagePeriod; label: string }> = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
];

const METRIC_OPTIONS: ReadonlyArray<{ value: UsageMetric; label: string }> = [
  { value: 'cost', label: 'Cost' },
  { value: 'tokens', label: 'Tokens' },
];

export interface UsageModalProps {
  open: boolean;
  onClose: () => void;
  /** The selected calendar window is owned by the caller, which reloads the aggregate. */
  period: UsagePeriod;
  onPeriodChange: (period: UsagePeriod) => void;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
  /** Already normalized, repository-level data. This component does not read local history itself. */
  overview: UsageOverview;
  /** Supplying a project scope makes the same modal a concise project detail view. */
  scope?: UsageScope;
  /** Selecting a project stays within this modal surface. */
  onProjectSelect?: (projectId: string) => void;
  /** Opens Settings > Usage. Routing remains with the Console shell. */
  onViewFullUsage: () => void;
}

/**
 * The short, calm overview reached from the title-bar Usage control.
 *
 * It shows the answer first, lets people choose a time window without leaving
 * their work, and reserves dense source diagnostics for Settings > Usage.
 */
export function UsageModal({
  open,
  onClose,
  period,
  onPeriodChange,
  metric,
  onMetricChange,
  overview,
  scope = { kind: 'all-projects' },
  onProjectSelect,
  onViewFullUsage,
}: UsageModalProps): React.JSX.Element {
  const headingId = useId();
  const projectScoped = scope.kind === 'project';
  const scopeLabel = projectScoped && scope.projectName ? scope.projectName : 'All projects';
  const subtitle = projectScoped && scope.projectName
    ? `Usage for ${scope.projectName}.`
    : 'Usage across your projects.';
  const breakdownLabel = projectScoped ? 'By harness' : 'Projects';
  const breakdownNote = projectScoped ? 'Harness totals' : 'Repository totals';

  return (
    <Modal
      open={open}
      title="Usage"
      subtitle={subtitle}
      onClose={onClose}
      width={720}
      density="compact"
      footer={(
        <div className="flex items-center justify-between gap-4">
          <p className="type-hint normal-case tracking-normal text-muted-foreground">
            Local records. Costs retain their source confidence.
          </p>
          <SettingsButton label="View full usage" onClick={onViewFullUsage} variant="secondary" />
        </div>
      )}
    >
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="type-caption font-medium text-foreground">{scopeLabel}</p>
            <p className="mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">
              {overview.dateRangeLabel}{overview.updatedLabel ? ` · ${overview.updatedLabel}` : ''}
            </p>
          </div>
          <SettingsSegmented
            value={period}
            options={PERIOD_OPTIONS}
            onChange={onPeriodChange}
            ariaLabel="Usage period"
          />
        </div>

        <section
          aria-label="Usage overview"
          className="flex items-start justify-between gap-6 rounded-card border border-border bg-muted/30 px-4 py-3"
        >
          <div className="min-w-0">
            <p className="type-hint normal-case tracking-normal text-muted-foreground">{usageCostStateLabel(overview.cost)}</p>
            <div className="mt-1"><UsageCostValue cost={overview.cost} prominent /></div>
            <p className="mt-1 max-w-[390px] type-micro text-muted-foreground">
              {usageCostDescription(overview.cost)}
            </p>
          </div>
          <div className="shrink-0 border-l border-border pl-5 text-right">
            <p className="type-hint normal-case tracking-normal text-muted-foreground">Processed tokens</p>
            <p className="mt-1 type-display font-semibold tabular-nums text-foreground">
              {formatUsageTokens(overview.tokens.totalTokens)}
            </p>
            {overview.tokens.cacheSavings && (
              <p className="mt-1 type-micro text-muted-foreground">
                Cache saved <UsageCostValue cost={overview.tokens.cacheSavings} className="ml-1" />
              </p>
            )}
          </div>
        </section>

        <UsageMetricTiles tokens={overview.tokens} />

        <section aria-labelledby={`${headingId}-daily`}>
          <div className="flex items-center justify-between gap-3">
            <h2 id={`${headingId}-daily`} className="type-caption font-medium text-foreground">Daily usage</h2>
            <SettingsSegmented
              value={metric}
              options={METRIC_OPTIONS}
              onChange={onMetricChange}
              ariaLabel="Daily usage metric"
            />
          </div>
          <div className="mt-2 rounded-card border border-border bg-muted/20 px-3.5">
            <UsageDailyChart points={overview.daily} metric={metric} />
          </div>
        </section>

        <section aria-labelledby={`${headingId}-breakdown`}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 id={`${headingId}-breakdown`} className="type-caption font-medium text-foreground">{breakdownLabel}</h2>
            <p className="type-micro text-muted-foreground">{breakdownNote}</p>
          </div>
          {/* The breakdown sits in the same panel treatment as the chart, so a
              hovered row reads as a selection inside a surface rather than a
              band running the full width of the dialog. */}
          <div className="mt-2 rounded-card border border-border bg-muted/20 px-2 py-2">
            <div className="max-h-[176px] overflow-y-auto">
              <UsageProjectList
                projects={overview.projects}
                onProjectSelect={projectScoped ? undefined : onProjectSelect}
                emptyCopy={projectScoped ? 'No harness usage in this period.' : undefined}
                entityLabel={projectScoped ? 'Harness' : 'Project'}
              />
            </div>
          </div>
        </section>
      </div>
    </Modal>
  );
}
