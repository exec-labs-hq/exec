import { useCallback, useId, useMemo, useState } from 'react';

import {
  availableChartHarnesses,
  chartPointsFor,
} from '../model/daily-chart.js';
import type { UsageDailyPoint, UsageHarnessSummary, UsageMetric } from '../model/view.js';
import { UsageDailyChartInspector } from './UsageDailyChartInspector.js';
import { UsageDailyChartLegend } from './UsageDailyChartLegend.js';
import { UsageDailyChartPlot } from './UsageDailyChartPlot.js';
import { UsageDailyChartSkeleton } from './UsageDailyChartSkeleton.js';

export function UsageDailyChart({
  points,
  metric,
  harnesses,
  height = 140,
  loading = false,
}: {
  points: readonly UsageDailyPoint[];
  metric: UsageMetric;
  harnesses?: readonly UsageHarnessSummary[];
  height?: number;
  loading?: boolean;
}): React.JSX.Element {
  const captionId = useId();
  const [selectedHarnessId, setSelectedHarnessId] = useState<string | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const availableHarnesses = useMemo(
    () => availableChartHarnesses(points, harnesses),
    [points, harnesses],
  );
  const chartPoints = useMemo(
    () => chartPointsFor(points, metric, selectedHarnessId),
    [points, metric, selectedHarnessId],
  );
  const knownPoints = chartPoints.filter((point): point is typeof point & { value: number } => point.value !== null);
  const maximum = Math.max(...knownPoints.map((point) => point.value), 0);
  const activeIndex = hoveredIndex ?? focusedIndex ?? (points.length > 0 ? points.length - 1 : null);
  const inspectedPoint = activeIndex === null ? null : points[activeIndex] ?? null;
  const handleKeyDown = useCallback((event: React.KeyboardEvent, index: number) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setFocusedIndex(Math.max(0, index - 1));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setFocusedIndex(Math.min(points.length - 1, index + 1));
    }
  }, [points.length]);

  if (loading) return <UsageDailyChartSkeleton height={height} />;
  if (knownPoints.length === 0 || maximum === 0) {
    return (
      <div className="py-4">
        <p className="type-caption font-medium text-foreground">No {metric === 'cost' ? 'cost' : 'token'} activity in this period.</p>
        <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
          {metric === 'cost'
            ? 'Switch to tokens to review activity from sources without pricing data.'
            : 'Usage appears here once a coding harness reports token activity.'}
        </p>
      </div>
    );
  }

  return (
    <figure className="py-2" aria-labelledby={captionId}>
      <UsageDailyChartLegend harnesses={availableHarnesses} selectedHarnessId={selectedHarnessId} onSelectHarness={setSelectedHarnessId} />
      <UsageDailyChartInspector point={inspectedPoint} metric={metric} selectedHarnessId={selectedHarnessId} />
      <UsageDailyChartPlot
        points={chartPoints}
        metric={metric}
        maximum={maximum}
        activeIndex={activeIndex}
        hoveredIndex={hoveredIndex}
        captionId={captionId}
        height={height}
        selectedHarnessId={selectedHarnessId}
        onHover={setHoveredIndex}
        onFocus={setFocusedIndex}
        onNavigate={handleKeyDown}
      />
    </figure>
  );
}
