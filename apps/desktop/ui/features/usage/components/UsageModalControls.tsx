import { SettingsSegmented } from '../../settings/primitives/public.js';
import { PERIOD_OPTIONS } from '../model/usage-modal.js';
import type { UsageOverview, UsagePeriod, UsageScope } from '../model/view.js';

export function UsageModalControls({
  scope,
  overview,
  period,
  loading,
  onPeriodChange,
}: {
  scope: UsageScope;
  overview: UsageOverview;
  period: UsagePeriod;
  loading: boolean;
  onPeriodChange: (period: UsagePeriod) => void;
}): React.JSX.Element {
  const projectScoped = scope.kind === 'project';
  const scopeLabel = projectScoped && scope.projectName ? scope.projectName : 'All projects';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="type-caption font-medium text-foreground">{scopeLabel}</p>
        <p className="mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">
          {overview.dateRangeLabel}
          {loading ? ' · Loading local usage…' : overview.updatedLabel ? ` · ${overview.updatedLabel}` : ''}
        </p>
      </div>
      <SettingsSegmented value={period} options={PERIOD_OPTIONS} onChange={onPeriodChange} ariaLabel="Usage period" />
    </div>
  );
}
