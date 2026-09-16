import { harnessColorTokens } from '../model/report.js';
import { formatUsageCost, formatUsageTokens } from '../lib/formatters.js';
import { formatFullDay } from '../model/daily-chart.js';
import type { UsageDailyPoint, UsageMetric } from '../model/view.js';

export function UsageDailyChartInspector({
  point,
  metric,
  selectedHarnessId,
}: {
  point: UsageDailyPoint | null;
  metric: UsageMetric;
  selectedHarnessId: string | null;
}): React.JSX.Element {
  return (
    <div className="mb-2 flex min-h-[38px] items-center justify-between gap-3 rounded-sm border border-border/40 bg-muted/20 px-3 py-1.5" aria-live="polite">
      {point ? (
        <>
          <div className="min-w-0 flex items-baseline gap-2">
            <span className="type-caption font-medium text-foreground">{point.day ? formatFullDay(point.day) : point.label}</span>
            <span className="type-caption tabular-nums font-semibold text-foreground">
              {metric === 'tokens' ? `${formatUsageTokens(point.tokens)} tokens` : formatUsageCost(point.cost)}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {point.harnesses.length > 0 ? point.harnesses.map((harness) => {
              if (selectedHarnessId !== null && selectedHarnessId !== harness.harnessId) return null;
              const colors = harnessColorTokens(harness.harnessId);
              const valueLabel = metric === 'tokens' ? formatUsageTokens(harness.tokens) : formatUsageCost(harness.cost);
              return (
                <span key={harness.harnessId} className="inline-flex items-center gap-1 rounded-compact-control bg-muted/40 px-1.5 py-0.5 type-micro text-foreground">
                  <span className={`h-1.5 w-1.5 rounded-full ${colors.dot}`} />
                  <span className="text-muted-foreground">{harness.displayName}:</span>
                  <span className="tabular-nums font-medium">{valueLabel}</span>
                </span>
              );
            }) : <span className="type-micro text-muted-foreground">No recorded activity</span>}
          </div>
        </>
      ) : <span className="type-micro text-muted-foreground">Hover or use arrow keys to inspect daily harness split</span>}
    </div>
  );
}
