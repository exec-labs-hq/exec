import { useId } from 'react';
import { Skeleton } from '@astryxdesign/core/Skeleton';

import { UsageGlyph } from '../../shared/icons.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsSegmented,
} from './SettingsPrimitives.js';
import {
  formatUsageTokens,
  UsageCoverageList,
  UsageCostValue,
  UsageDailyChart,
  UsageHarnessList,
  UsageModelList,
  usageCostDescription,
  usageCostStateLabel,
} from '../usage/UsagePrimitives.js';
import type { UsageMetric, UsageOverview, UsagePeriod } from '../usage/usage-model.js';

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

export interface UsageSettingsPageProps {
  period: UsagePeriod;
  onPeriodChange: (period: UsagePeriod) => void;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
  overview: UsageOverview;
  /** Caller-owned modal navigation for a repository detail view. */
  onProjectSelect?: (projectId: string) => void;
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

function projectDescription(harnesses: readonly string[], fallback?: string): string {
  if (fallback) return fallback;
  if (harnesses.length === 0) return 'No coding harness usage recorded in this period.';
  const names = harnesses.slice(0, 3).join(' · ');
  return harnesses.length > 3 ? `${names} +${harnesses.length - 3}` : names;
}

/**
 * The detailed, full-window companion to the small Usage modal.
 *
 * It keeps all numbers repository-level and retains source provenance beside
 * each summary, so a person never has to guess whether an amount is a bill or
 * an estimate.
 */
export function UsageSettingsPage({
  period,
  onPeriodChange,
  metric,
  onMetricChange,
  overview,
  onProjectSelect,
  loading = false,
  error = null,
  hasData = false,
  onRetry,
}: UsageSettingsPageProps): React.JSX.Element {
  const headingId = useId();
  const cacheActivity = [
    overview.tokens.cacheReadTokens != null ? `Read ${formatUsageTokens(overview.tokens.cacheReadTokens)}` : null,
    overview.tokens.cacheWriteTokens != null ? `Write ${formatUsageTokens(overview.tokens.cacheWriteTokens)}` : null,
  ].filter((value): value is string => value != null).join(' · ') || 'No cache metrics were reported by the selected harnesses.';

  const header = (
    <SettingsHeader
      id="settings-section-heading"
      title="Usage"
      description="Costs and recorded tokens across your projects."
      icon={UsageGlyph}
      actions={(
        <SettingsSegmented
          value={period}
          options={PERIOD_OPTIONS}
          onChange={onPeriodChange}
          ariaLabel="Usage period"
        />
      )}
    />
  );

  if (error && !hasData) {
    return (
      <>
        {header}
        <SettingsGroup title="Usage unavailable" note={overview.dateRangeLabel} labelledBy={`${headingId}-unavailable`}>
          <SettingsRow
            title="No usage totals are shown."
            description="Refresh local usage to show only records that were read successfully."
            control={onRetry ? <SettingsButton label="Try again" onClick={onRetry} variant="secondary" /> : undefined}
          >
            <SettingsError message={error} />
          </SettingsRow>
        </SettingsGroup>
      </>
    );
  }

  return (
    <>
      {header}

      {error && (
        <SettingsGroup title="Couldn't refresh" note={overview.dateRangeLabel} labelledBy={`${headingId}-stale`}>
          <SettingsRow
            title="Showing the last successful read."
            description="The most recent refresh did not complete, so these totals may be out of date."
            control={onRetry ? <SettingsButton label="Try again" onClick={onRetry} variant="secondary" /> : undefined}
          >
            <SettingsError message={error} />
          </SettingsRow>
        </SettingsGroup>
      )}

      <SettingsGroup
        title="Overview"
        note={loading ? 'Loading local usage…' : overview.dateRangeLabel}
        labelledBy={`${headingId}-overview`}
      >
        {loading ? (
          <>
            <SettingsRow
              title={<Skeleton width={96} height={14} radius={1} index={0} />}
              description={<Skeleton width={260} height={12} radius={1} index={1} />}
              control={<Skeleton width={64} height={14} radius={1} index={2} />}
            />
            <SettingsRow
              title={<Skeleton width={112} height={14} radius={1} index={1} />}
              description={<Skeleton width={210} height={12} radius={1} index={2} />}
              control={<Skeleton width={72} height={14} radius={1} index={3} />}
            />
            <SettingsRow
              title={<Skeleton width={88} height={14} radius={1} index={2} />}
              description={<Skeleton width={240} height={12} radius={1} index={3} />}
              control={<Skeleton width={52} height={14} radius={1} index={4} />}
            />
          </>
        ) : (
          <>
            <SettingsRow
              title={period === 'today' ? "Today's spend" : usageCostStateLabel(overview.cost)}
              description={period === 'today' && overview.cost.amount != null ? 'Recorded spend across active harnesses today.' : usageCostDescription(overview.cost)}
              hint={overview.updatedLabel}
              control={<UsageCostValue cost={overview.cost} />}
            />
            <SettingsRow
              title="Processed tokens"
              description={`Input ${formatUsageTokens(overview.tokens.inputTokens)} · Output ${formatUsageTokens(overview.tokens.outputTokens)}`}
              control={<span className="type-caption font-medium tabular-nums text-foreground">{formatUsageTokens(overview.tokens.totalTokens)}</span>}
            />
            <SettingsRow
              title="Cache activity"
              description={cacheActivity}
              control={overview.tokens.cacheSavings ? <UsageCostValue cost={overview.tokens.cacheSavings} /> : undefined}
            />
            {overview.tokens.reasoningTokens != null && (
              <SettingsRow
                title="Reasoning output"
                description="Reported separately by supported coding harnesses."
                control={<span className="type-caption font-medium tabular-nums text-foreground">{formatUsageTokens(overview.tokens.reasoningTokens)}</span>}
              />
            )}
          </>
        )}
      </SettingsGroup>

      <SettingsGroup
        title="Daily usage"
        note={metric === 'cost' ? 'Cost by day' : 'Tokens by day'}
        labelledBy={`${headingId}-daily`}
        action={(
          <SettingsSegmented
            value={metric}
            options={METRIC_OPTIONS}
            onChange={onMetricChange}
            ariaLabel="Daily usage metric"
          />
        )}
      >
        <div className="px-4 py-2">
          <UsageDailyChart
            points={overview.daily}
            metric={metric}
            harnesses={overview.harnesses}
            height={160}
            loading={loading}
          />
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Coding harnesses"
        note="Active agent harnesses and token distribution"
        labelledBy={`${headingId}-harnesses`}
      >
        <div className="px-2 py-1">
          <UsageHarnessList
            harnesses={overview.harnesses}
            metric={metric}
            emptyCopy="No coding harness usage recorded in this period."
            loading={loading}
          />
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Agent coverage"
        note="Enabled agents checked for local history"
        labelledBy={`${headingId}-coverage`}
      >
        <div className="px-2 py-1">
          <UsageCoverageList sources={overview.sources} loading={loading} />
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Models"
        note="AI model token breakdown and reported cost"
        labelledBy={`${headingId}-models`}
      >
        <div className="px-2 py-1">
          <UsageModelList
            models={overview.models}
            emptyCopy="No model usage recorded in this period."
            loading={loading}
          />
        </div>
      </SettingsGroup>

      <SettingsGroup title="Projects" note="Repository totals" labelledBy={`${headingId}-projects`}>
        <div className="px-4">
          {loading ? (
            <>
              {[140, 110, 160].map((width, i) => (
                <SettingsRow
                  key={i}
                  title={<Skeleton width={width} height={14} radius={1} index={i} />}
                  description={<Skeleton width={220} height={12} radius={1} index={i + 1} />}
                  hint={<Skeleton width={90} height={11} radius={1} index={i + 2} />}
                  control={<Skeleton width={48} height={14} radius={1} index={i + 3} />}
                />
              ))}
            </>
          ) : overview.projects.length === 0 ? (
            <SettingsRow title="No project usage in this period." description="Recorded usage appears here after a coding harness reports it." />
          ) : overview.projects.map((project) => (
            <SettingsRow
              key={project.id}
              title={project.name}
              description={projectDescription(project.harnesses, project.description)}
              hint={`${formatUsageTokens(project.tokens.totalTokens)} processed tokens`}
              control={(
                <>
                  <UsageCostValue cost={project.cost} />
                  {onProjectSelect && <SettingsButton label="View" onClick={() => onProjectSelect(project.id)} variant="quiet" />}
                </>
              )}
            />
          ))}
        </div>
      </SettingsGroup>
    </>
  );
}
