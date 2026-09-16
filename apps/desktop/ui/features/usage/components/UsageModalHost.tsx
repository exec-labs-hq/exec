import { UsageModal } from './UsageModal.js';
import type {
  UsageMetric,
  UsageOverview,
  UsagePeriod,
  UsageScope,
} from '../model/view.js';

export interface UsageModalHostProps {
  scope: UsageScope | null;
  onCloseScope: () => void;
  period: UsagePeriod;
  onPeriodChange: (period: UsagePeriod) => void;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
  overview: UsageOverview;
  awaitingCurrentPeriod: boolean;
  loading: boolean;
  error: string | null;
  hasData: boolean;
  onRetry: () => void;
  onProjectSelect: (projectId: string) => void;
  onNavigateToFullUsage: () => void;
}

/** Adapts shell-owned Usage state to the compact Usage modal without owning it. */
export function UsageModalHost({
  scope,
  onCloseScope,
  period,
  onPeriodChange,
  metric,
  onMetricChange,
  overview,
  awaitingCurrentPeriod,
  loading,
  error,
  hasData,
  onRetry,
  onProjectSelect,
  onNavigateToFullUsage,
}: UsageModalHostProps): React.JSX.Element | null {
  if (!scope) return null;
  const visibleOverview = awaitingCurrentPeriod
    ? { ...overview, updatedLabel: 'Loading local usage…' }
    : loading
      ? { ...overview, updatedLabel: 'Refreshing local usage…' }
      : overview;

  return (
    <UsageModal
      open
      onClose={onCloseScope}
      period={period}
      onPeriodChange={onPeriodChange}
      metric={metric}
      onMetricChange={onMetricChange}
      overview={visibleOverview}
      scope={scope}
      onProjectSelect={onProjectSelect}
      onViewFullUsage={() => {
        onCloseScope();
        onNavigateToFullUsage();
      }}
      loading={awaitingCurrentPeriod || loading}
      error={error}
      hasData={hasData}
      onRetry={onRetry}
    />
  );
}
