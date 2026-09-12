import { useId, useState } from 'react';
import { Modal } from '../modals/Modal.js';
import { SettingsButton, SettingsSegmented } from '../settings/SettingsPrimitives.js';
import {
  UsageCostValue,
  UsageCoverageList,
  UsageDailyChart,
  UsageHarnessList,
  UsageMetricTiles,
  UsageModelList,
  UsageOverviewHeroSkeleton,
  UsageProjectList,
  formatUsageTokens,
  usageCostDescription,
  usageCostStateLabel,
} from './UsagePrimitives.js';
import type { UsageMetric, UsageOverview, UsagePeriod, UsageScope } from './usage-model.js';

const PERIOD_OPTIONS: ReadonlyArray<{ value: UsagePeriod; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
];

const METRIC_OPTIONS: ReadonlyArray<{ value: UsageMetric; label: string }> = [
  { value: 'cost', label: 'Cost' },
  { value: 'tokens', label: 'Tokens' },
];

const BREAKDOWN_OPTIONS: ReadonlyArray<{ value: 'projects' | 'harnesses' | 'models'; label: string }> = [
  { value: 'projects', label: 'Projects' },
  { value: 'harnesses', label: 'Harnesses' },
  { value: 'models', label: 'Models' },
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
  /** Set to true while usage aggregates are loading from local history or IPC */
  loading?: boolean;
  /** The most recent local read failed. Rendered as a blocking state only when
   *  no successful report exists yet; otherwise it is a non-blocking notice. */
  error?: string | null;
  /** Whether a successful report for the current period is already on screen. */
  hasData?: boolean;
  /** Starts a fresh bounded local read after an initial failure. */
  onRetry?: () => void;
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
  loading = false,
  error = null,
  hasData = false,
  onRetry,
}: UsageModalProps): React.JSX.Element {
  const headingId = useId();
  const [breakdownKind, setBreakdownKind] = useState<'projects' | 'harnesses' | 'models'>('projects');
  const [showAllCoverage, setShowAllCoverage] = useState(false);
  const projectScoped = scope.kind === 'project';
  const scopeLabel = projectScoped && scope.projectName ? scope.projectName : 'All projects';
  const subtitle = projectScoped && scope.projectName
    ? `Usage for ${scope.projectName}.`
    : 'Usage across your projects.';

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
              {overview.dateRangeLabel}
              {loading ? ' · Loading local usage…' : overview.updatedLabel ? ` · ${overview.updatedLabel}` : ''}
            </p>
          </div>
          <SettingsSegmented
            value={period}
            options={PERIOD_OPTIONS}
            onChange={onPeriodChange}
            ariaLabel="Usage period"
          />
        </div>

        {error && !hasData ? (
          <section
            role="alert"
            className="rounded-card border border-border bg-muted/30 px-4 py-3"
          >
            <p className="type-caption font-medium text-foreground">{error}</p>
            <p className="mt-1 type-micro text-muted-foreground">
              No usage totals are shown until the local read succeeds.
            </p>
            {onRetry && <div className="mt-3"><SettingsButton label="Try again" onClick={onRetry} variant="secondary" /></div>}
          </section>
        ) : (
          <>
            {error && (
              <section
                role="alert"
                className="flex items-center justify-between gap-3 rounded-card border border-border bg-muted/30 px-3 py-2"
              >
                <p className="type-micro text-muted-foreground">
                  {error} Showing the last successful read.
                </p>
                {onRetry && <SettingsButton label="Try again" onClick={onRetry} variant="secondary" />}
              </section>
            )}
            {loading ? (
              <UsageOverviewHeroSkeleton />
            ) : (
              <section
                aria-label="Usage overview"
                className="flex items-start justify-between gap-6 rounded-card border border-border bg-muted/30 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="type-hint normal-case tracking-normal text-muted-foreground">
                    {period === 'today' ? "Today's spend" : usageCostStateLabel(overview.cost)}
                  </p>
                  <div className="mt-1"><UsageCostValue cost={overview.cost} prominent /></div>
                  <p className="mt-1 max-w-[390px] type-micro text-muted-foreground">
                    {period === 'today' && overview.cost.amount != null
                      ? 'Recorded spend across active harnesses today.'
                      : usageCostDescription(overview.cost)}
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
            )}

            <UsageMetricTiles tokens={overview.tokens} loading={loading} />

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
              <div className="mt-2 rounded-card border border-border bg-muted/20 px-3.5 py-1">
                <UsageDailyChart
                  points={overview.daily}
                  metric={metric}
                  harnesses={overview.harnesses}
                  height={135}
                  loading={loading}
                />
              </div>
            </section>

            <section aria-labelledby={`${headingId}-breakdown`}>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 id={`${headingId}-breakdown`} className="type-caption font-medium text-foreground">
                    {projectScoped ? 'Harness breakdown' : 'Breakdown'}
                  </h2>
                  <p className="type-micro text-muted-foreground">
                    {projectScoped
                      ? 'Coding harness distribution'
                      : breakdownKind === 'projects'
                        ? 'Repository totals'
                        : breakdownKind === 'harnesses'
                          ? 'Active coding harnesses'
                          : 'AI model distribution'}
                  </p>
                </div>
                {!projectScoped && (
                  <SettingsSegmented
                    value={breakdownKind}
                    options={BREAKDOWN_OPTIONS}
                    onChange={setBreakdownKind}
                    ariaLabel="Breakdown view"
                  />
                )}
              </div>
              {/* The breakdown sits in the same panel treatment as the chart, so a
                  hovered row reads as a selection inside a surface rather than a
                  band running the full width of the dialog. */}
              <div className="mt-2 rounded-card border border-border bg-muted/20 px-2 py-2">
                <div className="max-h-[176px] overflow-y-auto">
                  {projectScoped || breakdownKind === 'harnesses' ? (
                    <UsageHarnessList
                      harnesses={overview.harnesses}
                      metric={metric}
                      emptyCopy={projectScoped ? 'No harness usage in this project.' : 'No harness usage in this period.'}
                      loading={loading}
                    />
                  ) : breakdownKind === 'models' ? (
                    <UsageModelList
                      models={overview.models}
                      emptyCopy="No AI model usage in this period."
                      loading={loading}
                    />
                  ) : (
                    <UsageProjectList
                      projects={overview.projects}
                      onProjectSelect={onProjectSelect}
                      emptyCopy="No project usage in this period."
                      entityLabel="Project"
                      loading={loading}
                    />
                  )}
                </div>
              </div>
            </section>

            <section className="border-t border-border pt-3.5" aria-labelledby={`${headingId}-coverage`}>
              <div className="flex items-center justify-between gap-3 px-1">
                <div>
                  <h2 id={`${headingId}-coverage`} className="type-caption font-medium text-foreground">Agent coverage</h2>
                  <p className="type-micro text-muted-foreground">Enabled coding agents checked for local history</p>
                </div>
                {!loading && (
                  <span className="type-micro tabular-nums text-muted-foreground">
                    {overview.sources?.length ?? 0} {overview.sources?.length === 1 ? 'agent' : 'agents'}
                  </span>
                )}
              </div>
              <div className="mt-2 rounded-card border border-border bg-muted/20 px-2 py-1.5">
                <UsageCoverageList
                  sources={showAllCoverage ? overview.sources : overview.sources?.slice(0, 4)}
                  loading={loading}
                />
                {!loading && (overview.sources?.length ?? 0) > 4 && (
                  <div className="border-t border-border/40 px-2 pt-1.5 pb-0.5">
                    <SettingsButton
                      label={showAllCoverage ? 'Show fewer agents' : `Show all ${overview.sources?.length} agents`}
                      onClick={() => setShowAllCoverage((current) => !current)}
                      variant="quiet"
                    />
                  </div>
                )}
              </div>
            </section>
          </>
        )}
      </div>
    </Modal>
  );
}
