import { SettingsButton } from '../../settings/primitives/public.js';
import { formatUsageTokens, usageCostDescription, usageCostStateLabel } from '../lib/formatters.js';
import type { UsageOverview, UsagePeriod } from '../model/view.js';
import { UsageCostValue } from './UsageCostValue.js';
import { UsageMetricTiles } from './UsageMetricTiles.js';
import { UsageOverviewHeroSkeleton } from './UsageOverviewHeroSkeleton.js';

export function UsageModalOverview({
  overview,
  period,
  loading,
  error,
  hasData,
  onRetry,
}: {
  overview: UsageOverview;
  period: UsagePeriod;
  loading: boolean;
  error: string | null;
  hasData: boolean;
  onRetry?: () => void;
}): React.JSX.Element {
  if (error && !hasData) {
    return (
      <section role="alert" className="rounded-card border border-border bg-muted/30 px-4 py-3">
        <p className="type-caption font-medium text-foreground">{error}</p>
        <p className="mt-1 type-micro text-muted-foreground">No usage totals are shown until the local read succeeds.</p>
        {onRetry && <div className="mt-3"><SettingsButton label="Try again" onClick={onRetry} variant="secondary" /></div>}
      </section>
    );
  }
  return (
    <>
      {error && (
        <section role="alert" className="flex items-center justify-between gap-3 rounded-card border border-border bg-muted/30 px-3 py-2">
          <p className="type-micro text-muted-foreground">{error} Showing the last successful read.</p>
          {onRetry && <SettingsButton label="Try again" onClick={onRetry} variant="secondary" />}
        </section>
      )}
      {loading ? <UsageOverviewHeroSkeleton /> : (
        <section aria-label="Usage overview" className="flex items-start justify-between gap-6 rounded-card border border-border bg-muted/30 px-4 py-3">
          <div className="min-w-0">
            <p className="type-hint normal-case tracking-normal text-muted-foreground">{period === 'today' ? "Today's spend" : usageCostStateLabel(overview.cost)}</p>
            <div className="mt-1"><UsageCostValue cost={overview.cost} prominent /></div>
            <p className="mt-1 max-w-[390px] type-micro text-muted-foreground">
              {period === 'today' && overview.cost.amount != null ? 'Recorded spend across active harnesses today.' : usageCostDescription(overview.cost)}
            </p>
          </div>
          <div className="shrink-0 border-l border-border pl-5 text-right">
            <p className="type-hint normal-case tracking-normal text-muted-foreground">Processed tokens</p>
            <p className="mt-1 type-display font-semibold tabular-nums text-foreground">{formatUsageTokens(overview.tokens.totalTokens)}</p>
            {overview.tokens.cacheSavings && <p className="mt-1 type-micro text-muted-foreground">Cache saved <UsageCostValue cost={overview.tokens.cacheSavings} className="ml-1" /></p>}
          </div>
        </section>
      )}
      <UsageMetricTiles tokens={overview.tokens} loading={loading} />
    </>
  );
}
