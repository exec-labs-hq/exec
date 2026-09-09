import { useId } from 'react';

import { UsageGlyph } from '../../shared/icons.js';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsSegmented,
} from './SettingsPrimitives.js';
import {
  formatUsageTokens,
  UsageCostValue,
  UsageDailyChart,
  usageCostDescription,
  usageCostStateLabel,
} from '../usage/UsagePrimitives.js';
import type { UsageMetric, UsageOverview, UsagePeriod } from '../usage/usage-model.js';

const PERIOD_OPTIONS: ReadonlyArray<{ value: UsagePeriod; label: string }> = [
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
}: UsageSettingsPageProps): React.JSX.Element {
  const headingId = useId();
  const cacheActivity = [
    overview.tokens.cacheReadTokens != null ? `Read ${formatUsageTokens(overview.tokens.cacheReadTokens)}` : null,
    overview.tokens.cacheWriteTokens != null ? `Write ${formatUsageTokens(overview.tokens.cacheWriteTokens)}` : null,
  ].filter((value): value is string => value != null).join(' · ') || 'No cache metrics were reported by the selected harnesses.';

  return (
    <>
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

      <SettingsGroup title="Overview" note={overview.dateRangeLabel} labelledBy={`${headingId}-overview`}>
        <SettingsRow
          title={usageCostStateLabel(overview.cost)}
          description={usageCostDescription(overview.cost)}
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
        <UsageDailyChart points={overview.daily} metric={metric} />
      </SettingsGroup>

      <SettingsGroup title="Projects" note="Repository totals" labelledBy={`${headingId}-projects`}>
        <div className="px-4">
          {overview.projects.length === 0 ? (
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
