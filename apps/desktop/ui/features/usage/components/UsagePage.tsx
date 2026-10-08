import { useState } from 'react';

import { UsageGlyph } from '../../../components/icons/index.js';
import { SettingsButton, SettingsEmpty, SettingsError, SettingsGroup, SettingsHeader, SettingsRow, SettingsSegmented } from '../../settings/primitives/public.js';
import { usageNotices } from '../model/notices.js';
import { DEFAULT_USAGE_PERIOD, USAGE_PERIODS, type UsagePeriod } from '../model/period.js';
import type { UsageMetric } from '../model/summarize.js';
import { useUsageReport } from '../runtime/useUsageReport.js';
import { UsageBreakdown } from './UsageBreakdown.js';
import { UsageChart } from './UsageChart.js';
import { UsageOverview } from './UsageOverview.js';
import { UsageSkeleton } from './UsageSkeleton.js';

/** Settings > Usage: what the coding agents on this Mac processed, and roughly what it cost. */
export function UsagePage(): React.JSX.Element {
  const [period, setPeriod] = useState<UsagePeriod>(DEFAULT_USAGE_PERIOD);
  const [metric, setMetric] = useState<UsageMetric>('tokens');
  const { summary, refreshing, error, refresh } = useUsageReport(period);
  const notices = summary ? usageNotices(summary) : [];

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="Usage"
        description="Tokens and estimated cost across the coding agents on this Mac."
        icon={UsageGlyph}
        actions={(
          <>
            <SettingsSegmented value={period} options={USAGE_PERIODS} onChange={setPeriod} ariaLabel="Usage period" />
            <SettingsButton label="Refresh" onClick={refresh} busy={refreshing} busyLabel="Refreshing" />
          </>
        )}
      />
      {error && (
        <SettingsGroup>
          <SettingsRow
            title={summary ? "Couldn't refresh usage" : 'Usage unavailable'}
            description={summary ? 'Showing the last successful read.' : 'Nothing is shown until usage has been read.'}
            control={<SettingsButton label="Try again" onClick={refresh} variant="secondary" />}
          >
            <SettingsError message={error} />
          </SettingsRow>
        </SettingsGroup>
      )}
      {!summary && !error && <UsageSkeleton />}
      {notices.length > 0 && (
        <ul role="status" className="mt-4 space-y-1 rounded-card border border-border bg-muted/40 px-3.5 py-2.5">
          {notices.map((notice) => (
            <li key={notice} className="type-hint normal-case tracking-normal text-muted-foreground">{notice}</li>
          ))}
        </ul>
      )}
      {summary && !summary.hasUsage && (
        <SettingsGroup>
          <SettingsEmpty
            title="No coding agent activity in this period."
            description="Usage appears here once an agent such as Codex, Claude Code, or Pi runs on this Mac."
          />
        </SettingsGroup>
      )}
      {summary?.hasUsage && (
        <>
          <UsageOverview summary={summary} />
          <UsageChart summary={summary} metric={metric} onMetricChange={setMetric} />
          <UsageBreakdown summary={summary} metric={metric} />
        </>
      )}
    </>
  );
}
