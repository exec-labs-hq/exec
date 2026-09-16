import { Skeleton } from '@astryxdesign/core/Skeleton';

import { SettingsGroup, SettingsRow } from '../primitives/public.js';
import {
  formatUsageTokens,
  usageCostDescription,
  usageCostStateLabel,
  UsageCostValue,
  type UsageOverview,
  type UsagePeriod,
} from '../../usage/settings/public.js';

export function UsageSettingsOverview({
  headingId,
  loading,
  overview,
  period,
}: {
  headingId: string;
  loading: boolean;
  overview: UsageOverview;
  period: UsagePeriod;
}): React.JSX.Element {
  const cacheActivity = [
    overview.tokens.cacheReadTokens != null ? `Read ${formatUsageTokens(overview.tokens.cacheReadTokens)}` : null,
    overview.tokens.cacheWriteTokens != null ? `Write ${formatUsageTokens(overview.tokens.cacheWriteTokens)}` : null,
  ].filter((value): value is string => value != null).join(' · ') || 'No cache metrics were reported by the selected harnesses.';

  return (
    <SettingsGroup title="Overview" note={loading ? 'Loading local usage…' : overview.dateRangeLabel} labelledBy={`${headingId}-overview`}>
      {loading ? (
        <>
          <SettingsRow title={<Skeleton width={96} height={14} radius={1} index={0} />} description={<Skeleton width={260} height={12} radius={1} index={1} />} control={<Skeleton width={64} height={14} radius={1} index={2} />} />
          <SettingsRow title={<Skeleton width={112} height={14} radius={1} index={1} />} description={<Skeleton width={210} height={12} radius={1} index={2} />} control={<Skeleton width={72} height={14} radius={1} index={3} />} />
          <SettingsRow title={<Skeleton width={88} height={14} radius={1} index={2} />} description={<Skeleton width={240} height={12} radius={1} index={3} />} control={<Skeleton width={52} height={14} radius={1} index={4} />} />
        </>
      ) : (
        <>
          <SettingsRow
            title={period === 'today' ? "Today's spend" : usageCostStateLabel(overview.cost)}
            description={period === 'today' && overview.cost.amount != null ? 'Recorded spend across active harnesses today.' : usageCostDescription(overview.cost)}
            hint={overview.updatedLabel}
            control={<UsageCostValue cost={overview.cost} />}
          />
          <SettingsRow title="Processed tokens" description={`Input ${formatUsageTokens(overview.tokens.inputTokens)} · Output ${formatUsageTokens(overview.tokens.outputTokens)}`} control={<span className="type-caption font-medium tabular-nums text-foreground">{formatUsageTokens(overview.tokens.totalTokens)}</span>} />
          <SettingsRow title="Cache activity" description={cacheActivity} control={overview.tokens.cacheSavings ? <UsageCostValue cost={overview.tokens.cacheSavings} /> : undefined} />
          {overview.tokens.reasoningTokens != null && <SettingsRow title="Reasoning output" description="Reported separately by supported coding harnesses." control={<span className="type-caption font-medium tabular-nums text-foreground">{formatUsageTokens(overview.tokens.reasoningTokens)}</span>} />}
        </>
      )}
    </SettingsGroup>
  );
}
