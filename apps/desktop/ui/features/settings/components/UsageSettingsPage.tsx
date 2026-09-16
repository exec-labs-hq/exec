import { useId } from 'react';

import { SettingsButton, SettingsError, SettingsGroup, SettingsRow } from '../primitives/public.js';
import type { UsageMetric, UsageOverview, UsagePeriod } from '../../usage/settings/public.js';
import { UsageSettingsBreakdowns } from './UsageSettingsBreakdowns.js';
import { UsageSettingsHeader } from './UsageSettingsHeader.js';
import { UsageSettingsOverview } from './UsageSettingsOverview.js';
import { UsageSettingsProjects } from './UsageSettingsProjects.js';

export interface UsageSettingsPageProps {
  period: UsagePeriod;
  onPeriodChange: (period: UsagePeriod) => void;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
  overview: UsageOverview;
  onProjectSelect?: (projectId: string) => void;
  loading?: boolean;
  error?: string | null;
  hasData?: boolean;
  onRetry?: () => void;
}

/** Detailed Settings companion to the compact Usage modal. */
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
  const header = <UsageSettingsHeader period={period} onPeriodChange={onPeriodChange} />;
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
      <UsageSettingsOverview headingId={headingId} loading={loading} overview={overview} period={period} />
      <UsageSettingsBreakdowns headingId={headingId} loading={loading} metric={metric} onMetricChange={onMetricChange} overview={overview} />
      <UsageSettingsProjects headingId={headingId} loading={loading} onProjectSelect={onProjectSelect} overview={overview} />
    </>
  );
}
