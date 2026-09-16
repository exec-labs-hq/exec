import { Skeleton } from '@astryxdesign/core/Skeleton';

import { harnessColorTokens } from '../model/report.js';
import type { UsageHarnessSummary, UsageMetric } from '../model/view.js';
import { formatUsageTokens } from '../lib/formatters.js';
import { UsageCostValue } from './UsageCostValue.js';

const HARNESS_ROW_GRID = 'grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] items-center gap-3 px-2.5 py-2';

export function UsageHarnessListSkeleton({ count = 3 }: { count?: number }): React.JSX.Element {
  return (
    <div role="status" aria-label="Loading coding harnesses">
      <span className="sr-only">Loading coding harnesses…</span>
      <div className="grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] gap-3 px-2.5 pb-1.5 type-hint normal-case tracking-normal text-muted-foreground">
        <span>Harness</span>
        <span className="text-right">Sessions</span>
        <span className="text-right">Tokens</span>
        <span className="text-right">Cost</span>
      </div>
      <div className="divide-y divide-border/20">
        {Array.from({ length: count }).map((_, index) => (
          <div key={index} className="grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] items-center gap-3 px-2.5 py-2.5">
            <div className="min-w-0 pr-2 space-y-2">
              <div className="flex items-center gap-2">
                <Skeleton width={8} height={8} radius="rounded" index={index} />
                <Skeleton width={index === 0 ? 95 : index === 1 ? 75 : 105} height={13} radius={1} index={index + 1} />
                <Skeleton width={26} height={10} radius={1} index={index + 2} />
              </div>
              <div className="mt-1 h-1 w-full max-w-[160px]">
                <Skeleton width={index === 0 ? '75%' : index === 1 ? '45%' : '25%'} height={4} radius="rounded" index={index} />
              </div>
            </div>
            <div className="flex justify-end"><Skeleton width={24} height={13} radius={1} index={index + 1} /></div>
            <div className="flex flex-col items-end gap-1">
              <Skeleton width={52} height={13} radius={1} index={index + 1} />
              <Skeleton width={68} height={9} radius={1} index={index + 2} />
            </div>
            <div className="flex justify-end"><Skeleton width={42} height={13} radius={1} index={index + 2} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function UsageHarnessList({
  harnesses,
  metric: _metric = 'tokens',
  onSelectHarness,
  emptyCopy = 'No harness activity recorded in this period.',
  loading = false,
}: {
  harnesses: readonly UsageHarnessSummary[];
  metric?: UsageMetric;
  onSelectHarness?: (harnessId: string) => void;
  emptyCopy?: string;
  loading?: boolean;
}): React.JSX.Element {
  if (loading) return <UsageHarnessListSkeleton />;
  if (harnesses.length === 0) return <div className="px-2 py-3 type-caption text-muted-foreground">{emptyCopy}</div>;

  return (
    <div role="list" aria-label="Usage by coding harness">
      <div className="grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] gap-3 px-2.5 pb-1.5 type-hint normal-case tracking-normal text-muted-foreground">
        <span>Harness</span><span className="text-right">Sessions</span><span className="text-right">Tokens</span><span className="text-right">Cost</span>
      </div>
      {harnesses.map((harness) => {
        const colors = harnessColorTokens(harness.id);
        const content = (
          <>
            <div className="min-w-0 pr-2">
              <div className="flex items-center gap-2">
                <span className={`h-2 w-2 shrink-0 rounded-full ${colors.dot}`} />
                <p className="truncate type-caption font-medium text-foreground">{harness.name}</p>
                <span className="type-micro tabular-nums text-muted-foreground">{harness.sharePercentage}%</span>
              </div>
              <div className="mt-1.5 h-1 w-full max-w-[160px] overflow-hidden rounded-full bg-muted/60">
                <div className={`h-full rounded-full ${colors.bg}`} style={{ width: `${Math.max(4, harness.sharePercentage)}%` }} />
              </div>
            </div>
            <span className="shrink-0 text-right type-caption tabular-nums text-muted-foreground">{harness.sessionsWithUsage}</span>
            <div className="shrink-0 text-right">
              <span className="type-caption tabular-nums text-foreground font-medium">{formatUsageTokens(harness.tokens.totalTokens)}</span>
              {(harness.tokens.inputTokens > 0 || harness.tokens.outputTokens > 0) && (
                <p className="type-micro text-muted-foreground tabular-nums">{formatUsageTokens(harness.tokens.inputTokens)} in · {formatUsageTokens(harness.tokens.outputTokens)} out</p>
              )}
            </div>
            <UsageCostValue cost={harness.cost} className="shrink-0 text-right font-medium" />
          </>
        );
        const className = `${HARNESS_ROW_GRID} rounded-sm transition-colors duration-(--duration-fast) `
          + (onSelectHarness ? 'w-full text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring cursor-pointer' : '');
        return onSelectHarness
          ? <button key={harness.id} type="button" onClick={() => onSelectHarness(harness.id)} className={className}>{content}</button>
          : <div key={harness.id} className={className}>{content}</div>;
      })}
    </div>
  );
}
