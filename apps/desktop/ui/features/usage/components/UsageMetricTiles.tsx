import { Skeleton } from '@astryxdesign/core/Skeleton';

import { tokenMetricTiles } from '../model/metric-tiles.js';
import type { UsageTokenTotals } from '../model/view.js';

/** Loading placeholder for the five-metric token summary. */
export function UsageMetricTilesSkeleton(): React.JSX.Element {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" role="status" aria-label="Loading token usage summary">
      <span className="sr-only">Loading token metrics…</span>
      {[
        { labelWidth: 34, valWidth: 42 }, { labelWidth: 40, valWidth: 46 }, { labelWidth: 56, valWidth: 38 },
        { labelWidth: 60, valWidth: 36 }, { labelWidth: 54, valWidth: 36 },
      ].map((tile, index) => (
        <div key={index} className="flex min-h-[66px] flex-col items-center justify-center text-center rounded-card border border-border bg-muted/20 px-3 py-2.5">
          <Skeleton width={tile.labelWidth} height={11} radius={1} index={index} />
          <div className="mt-1.5 flex items-baseline justify-center gap-1">
            <Skeleton width={tile.valWidth} height={14} radius={1} index={index + 1} />
            <Skeleton width={26} height={10} radius={1} index={index + 2} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Five fixed metrics that distinguish absent provider data from zero usage. */
export function UsageMetricTiles({ tokens, loading = false }: { tokens: UsageTokenTotals; loading?: boolean }): React.JSX.Element {
  if (loading) return <UsageMetricTilesSkeleton />;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" role="region" aria-label="Token usage metrics">
      {tokenMetricTiles(tokens).map((tile) => (
        <div key={tile.label} className="group relative flex min-h-[66px] flex-col items-center justify-center text-center rounded-card border border-border bg-muted/20 px-3 py-2.5 transition-colors duration-(--duration-fast) hover:bg-muted/30">
          <span className="type-hint truncate font-normal normal-case tracking-normal text-muted-foreground">{tile.label}</span>
          <div className="mt-1 flex items-baseline justify-center gap-1">
            <span className="type-caption font-semibold tabular-nums text-foreground sm:text-[13.5px]">{tile.value}</span>
            {tile.description && <span className={`type-micro truncate ${tile.recorded ? 'text-muted-foreground' : 'text-muted-foreground/60'}`}>{tile.description}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}
