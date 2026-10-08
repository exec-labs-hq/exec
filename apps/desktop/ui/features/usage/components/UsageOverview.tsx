import { SettingsGroup } from '../../settings/primitives/public.js';
import { formatCost, formatDay, formatTokens } from '../lib/format.js';
import type { UsageSummary } from '../model/summarize.js';

function Stat({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="min-w-0">
      <dt className="truncate type-hint normal-case tracking-normal text-muted-foreground">{label}</dt>
      <dd className="mt-1 truncate type-display tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

export function UsageOverview({ summary }: { summary: UsageSummary }): React.JSX.Element {
  const { totals } = summary;
  return (
    <SettingsGroup title="Overview">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 px-3.5 py-3.5 sm:grid-cols-5">
        <Stat label="Tokens processed" value={formatTokens(totals.tokens)} />
        <Stat label="Estimated cost" value={formatCost(totals.costUsd, totals.unpricedTokens > 0)} />
        <Stat label="Input" value={formatTokens(totals.uncachedInputTokens)} />
        <Stat label="Cached input" value={formatTokens(totals.cacheReadTokens)} />
        <Stat label="Output" value={formatTokens(totals.outputTokens)} />
      </dl>
      <p className="px-3.5 py-2 type-hint normal-case tracking-normal text-muted-foreground">
        Cost is an API list-price estimate as of {formatDay(summary.pricingAsOf)}, not a bill. Subscriptions are billed separately.
      </p>
    </SettingsGroup>
  );
}
