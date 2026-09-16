import { useId, useState } from 'react';

import { Modal } from '../../../components/Modal.js';
import { SettingsButton } from '../../settings/primitives/public.js';
import type { UsageBreakdownKind } from '../model/usage-modal.js';
import type { UsageMetric, UsageOverview, UsagePeriod, UsageScope } from '../model/view.js';
import { UsageModalBreakdown } from './UsageModalBreakdown.js';
import { UsageModalControls } from './UsageModalControls.js';
import { UsageModalCoverage } from './UsageModalCoverage.js';
import { UsageModalOverview } from './UsageModalOverview.js';

export interface UsageModalProps {
  open: boolean;
  onClose: () => void;
  period: UsagePeriod;
  onPeriodChange: (period: UsagePeriod) => void;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
  overview: UsageOverview;
  scope?: UsageScope;
  onProjectSelect?: (projectId: string) => void;
  onViewFullUsage: () => void;
  loading?: boolean;
  error?: string | null;
  hasData?: boolean;
  onRetry?: () => void;
}

/** The compact Usage overview reached from the Console title bar. */
export function UsageModal({
  open,
  onClose,
  period,
  onPeriodChange,
  metric,
  onMetricChange,
  overview,
  scope = { kind: 'all-projects' },
  onProjectSelect,
  onViewFullUsage,
  loading = false,
  error = null,
  hasData = false,
  onRetry,
}: UsageModalProps): React.JSX.Element {
  const headingId = useId();
  const [breakdownKind, setBreakdownKind] = useState<UsageBreakdownKind>('projects');
  const [showAllCoverage, setShowAllCoverage] = useState(false);
  const projectScoped = scope.kind === 'project';
  const subtitle = projectScoped && scope.projectName ? `Usage for ${scope.projectName}.` : 'Usage across your projects.';
  const initialError = Boolean(error && !hasData);

  return (
    <Modal
      open={open}
      title="Usage"
      subtitle={subtitle}
      onClose={onClose}
      width={720}
      density="compact"
      footer={(
        <div className="flex items-center justify-between gap-4">
          <p className="type-hint normal-case tracking-normal text-muted-foreground">Local records. Costs retain their source confidence.</p>
          <SettingsButton label="View full usage" onClick={onViewFullUsage} variant="secondary" />
        </div>
      )}
    >
      <div className="space-y-3.5">
        <UsageModalControls scope={scope} overview={overview} period={period} loading={loading} onPeriodChange={onPeriodChange} />
        <UsageModalOverview overview={overview} period={period} loading={loading} error={error} hasData={hasData} onRetry={onRetry} />
        {!initialError && (
          <>
            <UsageModalBreakdown
              breakdownKind={breakdownKind}
              headingId={headingId}
              loading={loading}
              metric={metric}
              onMetricChange={onMetricChange}
              onProjectSelect={onProjectSelect}
              onBreakdownKindChange={setBreakdownKind}
              overview={overview}
              scope={scope}
            />
            <UsageModalCoverage
              headingId={headingId}
              loading={loading}
              overview={overview}
              showAll={showAllCoverage}
              onToggleShowAll={() => setShowAllCoverage((current) => !current)}
            />
          </>
        )}
      </div>
    </Modal>
  );
}
