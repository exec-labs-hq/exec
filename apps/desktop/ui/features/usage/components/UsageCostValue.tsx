import { Skeleton } from '@astryxdesign/core/Skeleton';

import {
  formatUsageCost,
  usageCostStateLabel,
} from '../lib/formatters.js';
import type { UsageCost } from '../model/view.js';

/** The quiet compact value used in project rows and the larger overview total. */
export function UsageCostValue({
  cost,
  prominent = false,
  className = '',
  loading = false,
}: {
  cost: UsageCost;
  prominent?: boolean;
  className?: string;
  loading?: boolean;
}): React.JSX.Element {
  if (loading) {
    return <Skeleton width={prominent ? 88 : 52} height={prominent ? 24 : 14} radius={1} className={className} />;
  }
  const unavailable = cost.amount == null || cost.state === 'unavailable';
  return (
    <span
      className={`${prominent ? 'type-display font-semibold' : 'type-caption font-medium'} tabular-nums ${unavailable ? 'text-muted-foreground' : 'text-foreground'} ${className}`}
      aria-label={`${usageCostStateLabel(cost)}: ${formatUsageCost(cost)}`}
    >
      {formatUsageCost(cost)}
    </span>
  );
}
