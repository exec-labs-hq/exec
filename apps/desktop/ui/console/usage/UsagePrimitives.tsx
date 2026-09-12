import { useCallback, useId, useMemo, useState } from 'react';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import type {
  UsageCost,
  UsageDailyPoint,
  UsageHarnessDailyContribution,
  UsageHarnessSummary,
  UsageMetric,
  UsageModelSummary,
  UsageProject,
  UsageSourceStatus,
  UsageTokenTotals,
} from './usage-model.js';
import { harnessColorTokens } from './usage-report.js';

/** A token count that stays legible in a dense summary without losing its unit. */
export function formatUsageTokens(value: number): string {
  const safeValue = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (safeValue >= 1_000_000) return `${formatCompact(safeValue / 1_000_000)}M`;
  if (safeValue >= 1_000) return `${formatCompact(safeValue / 1_000)}K`;
  return new Intl.NumberFormat().format(Math.round(safeValue));
}

function formatCompact(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: value >= 100 ? 0 : 1 }).format(value);
}

/** The visible amount deliberately leaves unknown cost as words, never as zero. */
export function formatUsageCost(cost: UsageCost): string {
  if (cost.state === 'unavailable' || cost.amount == null || !Number.isFinite(cost.amount)) return 'Cost unavailable';
  const amount = Math.max(0, cost.amount);
  // A partial value below one half-cent formats as $0.00. That is not a zero
  // activity result: it means that the source could not price the day's work.
  if (cost.state === 'partial' && amount < 0.005) return 'Cost incomplete';

  try {
    const formatted = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: cost.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
    return cost.state === 'partial' ? `~${formatted}` : formatted;
  } catch {
    // A malformed provider currency must not prevent the rest of the usage
    // surface from rendering. The provider identifier remains visible.
    const fallback = `${amount.toFixed(2)} ${cost.currency}`;
    return cost.state === 'partial' ? `~${fallback}` : fallback;
  }
}

export function usageCostStateLabel(cost: UsageCost): string {
  switch (cost.state) {
    case 'reported': return 'Reported cost';
    case 'partial': return 'Partial cost';
    case 'unavailable': return 'Tokens recorded';
  }
}

/** One sentence of provenance, kept next to the number rather than hidden in a tooltip. */
export function usageCostDescription(cost: UsageCost): string {
  if (cost.detail) return cost.detail;
  switch (cost.state) {
    case 'reported': return 'Reported by this coding agent.';
    case 'partial': return 'Available for some sources. Other recorded usage cannot be priced yet.';
    case 'unavailable': return 'Tokens are recorded, but this source has no reliable cost data.';
  }
}

/** A dense, path-free list of the enabled agents checked for local history. */
export function UsageCoverageList({
  sources,
  loading = false,
}: {
  sources?: readonly UsageSourceStatus[];
  loading?: boolean;
}): React.JSX.Element {
  if (loading) {
    return (
      <div className="space-y-2 px-2 py-1">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} width={index === 1 ? 240 : 180} height={13} radius={1} index={index} />
        ))}
      </div>
    );
  }
  if (!sources || sources.length === 0) {
    return <p className="px-2 py-1 type-micro text-muted-foreground">No coding agents are enabled.</p>;
  }
  return (
    <ul aria-label="Agent coverage">
      {sources.map((source) => (
        <li key={source.id} className="border-b border-border px-2 py-2 last:border-b-0">
          <p className="type-caption font-medium text-foreground">{source.harness}</p>
          <p className="mt-0.5 type-micro text-muted-foreground">{source.description}</p>
        </li>
      ))}
    </ul>
  );
}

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
    return (
      <Skeleton
        width={prominent ? 88 : 52}
        height={prominent ? 24 : 14}
        radius={1}
        className={className}
      />
    );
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

/**
 * An Apple-grade loading placeholder for the top Usage overview hero section.
 * Preserves exact container boundaries and typographic rhythm without showing "Unavailable".
 */
export function UsageOverviewHeroSkeleton(): React.JSX.Element {
  return (
    <section
      aria-label="Usage overview"
      role="status"
      className="flex items-start justify-between gap-6 rounded-card border border-border bg-muted/30 px-4 py-3"
    >
      <span className="sr-only">Loading usage overview…</span>
      <div className="min-w-0 space-y-2">
        <Skeleton width={96} height={12} radius={1} index={0} />
        <div className="py-0.5">
          <Skeleton width={136} height={28} radius={2} index={1} />
        </div>
        <Skeleton width={260} height={12} radius={1} index={2} />
      </div>
      <div className="shrink-0 border-l border-border pl-5 text-right space-y-2">
        <div className="flex justify-end">
          <Skeleton width={88} height={12} radius={1} index={0} />
        </div>
        <div className="flex justify-end py-0.5">
          <Skeleton width={100} height={26} radius={2} index={1} />
        </div>
        <div className="flex justify-end">
          <Skeleton width={76} height={11} radius={1} index={2} />
        </div>
      </div>
    </section>
  );
}

interface UsageMetricTileData {
  label: string;
  value: string;
  description?: string;
  recorded: boolean;
}

export function tokenMetricTiles(tokens: UsageTokenTotals): UsageMetricTileData[] {
  return [
    {
      label: 'Input',
      value: formatUsageTokens(tokens.inputTokens),
      description: 'tokens',
      recorded: true,
    },
    {
      label: 'Output',
      value: formatUsageTokens(tokens.outputTokens),
      description: 'tokens',
      recorded: true,
    },
    {
      label: 'Cache read',
      value: tokens.cacheReadTokens != null ? formatUsageTokens(tokens.cacheReadTokens) : '-',
      description: tokens.cacheReadTokens != null ? 'tokens' : 'unrecorded',
      recorded: tokens.cacheReadTokens != null,
    },
    {
      label: 'Cache write',
      value: tokens.cacheWriteTokens != null ? formatUsageTokens(tokens.cacheWriteTokens) : '-',
      description: tokens.cacheWriteTokens != null ? 'tokens' : 'unrecorded',
      recorded: tokens.cacheWriteTokens != null,
    },
    {
      label: 'Reasoning',
      value: tokens.reasoningTokens != null ? formatUsageTokens(tokens.reasoningTokens) : '-',
      description: tokens.reasoningTokens != null ? 'tokens' : 'unrecorded',
      recorded: tokens.reasoningTokens != null,
    },
  ];
}

/**
 * An Apple-grade loading placeholder for the 5-metric token summary cards.
 */
export function UsageMetricTilesSkeleton(): React.JSX.Element {
  return (
    <div
      className="grid grid-cols-2 gap-2 sm:grid-cols-5"
      role="status"
      aria-label="Loading token usage summary"
    >
      <span className="sr-only">Loading token metrics…</span>
      {[
        { labelWidth: 34, valWidth: 42 },
        { labelWidth: 40, valWidth: 46 },
        { labelWidth: 56, valWidth: 38 },
        { labelWidth: 60, valWidth: 36 },
        { labelWidth: 54, valWidth: 36 },
      ].map((tile, i) => (
        <div
          key={i}
          className="flex min-h-[66px] flex-col items-center justify-center text-center rounded-card border border-border bg-muted/20 px-3 py-2.5"
        >
          <Skeleton width={tile.labelWidth} height={11} radius={1} index={i} />
          <div className="mt-1.5 flex items-baseline justify-center gap-1">
            <Skeleton width={tile.valWidth} height={14} radius={1} index={i + 1} />
            <Skeleton width={26} height={10} radius={1} index={i + 2} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * An Apple-grade metric cards grid for token usage.
 * Displays input, output, cache read, cache write, and reasoning metrics
 * in responsive rounded-card tiles centered horizontally and vertically.
 */
export function UsageMetricTiles({
  tokens,
  loading = false,
}: {
  tokens: UsageTokenTotals;
  loading?: boolean;
}): React.JSX.Element {
  if (loading) {
    return <UsageMetricTilesSkeleton />;
  }
  const tiles = tokenMetricTiles(tokens);
  return (
    <div
      className="grid grid-cols-2 gap-2 sm:grid-cols-5"
      role="region"
      aria-label="Token usage metrics"
    >
      {tiles.map((tile) => (
        <div
          key={tile.label}
          className="group relative flex min-h-[66px] flex-col items-center justify-center text-center rounded-card border border-border bg-muted/20 px-3 py-2.5 transition-colors duration-(--duration-fast) hover:bg-muted/30"
        >
          <span className="type-hint truncate font-normal normal-case tracking-normal text-muted-foreground">
            {tile.label}
          </span>
          <div className="mt-1 flex items-baseline justify-center gap-1">
            <span className="type-caption font-semibold tabular-nums text-foreground sm:text-[13.5px]">
              {tile.value}
            </span>
            {tile.description && (
              <span
                className={`type-micro truncate ${tile.recorded ? 'text-muted-foreground' : 'text-muted-foreground/60'}`}
              >
                {tile.description}
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function formatFullDay(day: string): string {
  const value = new Date(`${day}T12:00:00`);
  return Number.isNaN(value.getTime())
    ? day
    : new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(value);
}

function formatShortWeekday(day?: string, fallback?: string): string {
  if (day) {
    const value = new Date(`${day}T12:00:00`);
    if (!Number.isNaN(value.getTime())) {
      return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(value);
    }
  }
  return fallback ? fallback.split(' ')[0] ?? '' : '';
}

function formatDayNumber(day?: string, fallback?: string): string {
  if (day) {
    const value = new Date(`${day}T12:00:00`);
    if (!Number.isNaN(value.getTime())) {
      return String(value.getDate());
    }
  }
  return fallback ? fallback.split(' ')[1] ?? '' : '';
}

/**
 * An Apple-grade loading placeholder for the daily usage chart.
 * Features hairline reference gridlines, category pill silhouettes, and organic
 * stacked column silhouettes pulsing with staggered wave timing.
 */
export function UsageDailyChartSkeleton({
  height = 140,
}: {
  height?: number;
}): React.JSX.Element {
  return (
    <figure
      role="status"
      aria-label="Loading daily usage chart"
      className="relative flex flex-col justify-between py-1"
    >
      <span className="sr-only">Loading daily usage chart…</span>

      {/* Top Filter Bar / Legend Skeleton */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <div className="flex items-center gap-1.5">
          <Skeleton width={88} height={22} radius="rounded" index={0} />
          <Skeleton width={68} height={22} radius="rounded" index={1} />
          <Skeleton width={56} height={22} radius="rounded" index={2} />
        </div>
        <Skeleton width={140} height={12} radius={1} index={3} />
      </div>

      {/* Main Chart Canvas with Reference Grid and Columns */}
      <div
        className="relative flex select-none flex-col justify-end"
        style={{ height: `${height}px` }}
      >
        {/* Hairline Reference Gridlines */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-end border-b border-border/30 pb-0.5">
          <Skeleton width={32} height={10} radius={1} index={0} />
        </div>
        <div className="pointer-events-none absolute inset-x-0 top-1/2 flex items-center justify-end border-b border-border/20 pb-0.5">
          <Skeleton width={26} height={10} radius={1} index={1} />
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 border-b border-border" />

        {/* Stacked Bar Columns Container with Apple Proportions */}
        <div className="relative z-10 mx-auto flex h-full w-full max-w-[580px] items-end gap-2.5 sm:gap-4 px-1">
          {[42, 68, 35, 88, 54, 76, 45].map((heightPercent, index) => (
            <div
              key={index}
              className="group relative flex h-full w-full flex-1 max-w-[46px] sm:max-w-[52px] flex-col items-center justify-end rounded-t-[4px] bg-muted/15"
            >
              <div
                className="w-full flex-1 flex flex-col justify-end items-center"
                style={{ height: `${heightPercent}%` }}
              >
                <Skeleton
                  width="100%"
                  height="100%"
                  radius={1}
                  index={index}
                  className="rounded-t-[4px]"
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Axis Footer with Aligned Day Ticks */}
      <div className="relative mx-auto mt-2.5 flex w-full max-w-[580px] items-center justify-between gap-2.5 sm:gap-4 px-1">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day, index) => (
          <div key={day} className="flex flex-1 flex-col items-center justify-center gap-0.5">
            <Skeleton width={24} height={10} radius={1} index={index} />
            <Skeleton width={14} height={10} radius={1} index={index + 1} />
          </div>
        ))}
      </div>
    </figure>
  );
}

/**
 * An Apple-grade interactive daily usage chart with stacked coding-harness
 * series, fluid scrub inspection, hairline reference gridlines, and harness filtering.
 */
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
  if (loading) {
    return <UsageDailyChartSkeleton height={height} />;
  }
  const captionId = useId();
  const [selectedHarnessId, setSelectedHarnessId] = useState<string | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);

  // Discover all unique harnesses present across the given points or passed summaries
  const availableHarnesses = useMemo(() => {
    if (harnesses && harnesses.length > 0) {
      return harnesses.map((h) => ({ id: h.id, name: h.name }));
    }
    const map = new Map<string, string>();
    for (const point of points) {
      for (const h of point.harnesses) {
        if (!map.has(h.harnessId)) {
          map.set(h.harnessId, h.displayName);
        }
      }
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [points, harnesses]);

  // If a harness is filtered, compute daily values for that harness; otherwise total daily
  const chartPoints = useMemo(() => {
    return points.map((point) => {
      let value: number | null = null;
      if (selectedHarnessId != null) {
        const match = point.harnesses.find((h) => h.harnessId === selectedHarnessId);
        if (match) {
          value = metric === 'tokens'
            ? Math.max(0, match.tokens)
            : match.cost.state === 'unavailable' || match.cost.amount == null
              ? null
              : Math.max(0, match.cost.amount);
        } else {
          value = 0;
        }
      } else {
        value = metric === 'tokens'
          ? Math.max(0, point.tokens)
          : point.cost.state === 'unavailable' || point.cost.amount == null
            ? null
            : Math.max(0, point.cost.amount);
      }
      return {
        ...point,
        value,
      };
    });
  }, [points, metric, selectedHarnessId]);

  const knownPoints = chartPoints.filter((point): point is typeof point & { value: number } => point.value != null);
  const maximum = Math.max(...knownPoints.map((point) => point.value), 0);

  // Default active index to latest day if none hovered or focused
  const activeIndex = hoveredIndex ?? focusedIndex ?? (points.length > 0 ? points.length - 1 : null);
  const inspectedPoint = activeIndex != null ? points[activeIndex] : null;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent, index: number) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setFocusedIndex(Math.max(0, index - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setFocusedIndex(Math.min(points.length - 1, index + 1));
      }
    },
    [points.length],
  );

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

  // Reference ticks for hairline gridlines
  const maxTickLabel = metric === 'tokens' ? formatUsageTokens(maximum) : `$${maximum.toFixed(2)}`;
  const midTickLabel = metric === 'tokens' ? formatUsageTokens(maximum / 2) : `$${(maximum / 2).toFixed(2)}`;

  return (
    <figure className="py-2" aria-labelledby={captionId}>
      {/* Interactive Harness Filter Legend */}
      {availableHarnesses.length > 1 && (
        <div className="mb-2.5 flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Filter coding harness">
          <button
            type="button"
            onClick={() => setSelectedHarnessId(null)}
            className={`inline-flex items-center gap-1.5 rounded-compact-control px-2 py-0.5 type-micro transition-colors cursor-pointer ${
              selectedHarnessId === null
                ? 'bg-foreground text-background font-medium'
                : 'bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            All harnesses
          </button>
          {availableHarnesses.map((harness) => {
            const colors = harnessColorTokens(harness.id);
            const isSelected = selectedHarnessId === harness.id;
            return (
              <button
                key={harness.id}
                type="button"
                onClick={() => setSelectedHarnessId(isSelected ? null : harness.id)}
                className={`inline-flex items-center gap-1.5 rounded-compact-control px-2 py-0.5 type-micro transition-colors cursor-pointer ${
                  isSelected
                    ? `${colors.bg} text-white font-medium`
                    : 'bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${colors.dot}`} />
                <span>{harness.name}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Apple-grade Inspector Card */}
      <div
        className="mb-2 flex min-h-[38px] items-center justify-between gap-3 rounded-sm border border-border/40 bg-muted/20 px-3 py-1.5"
        aria-live="polite"
      >
        {inspectedPoint ? (
          <>
            <div className="min-w-0 flex items-baseline gap-2">
              <span className="type-caption font-medium text-foreground">
                {inspectedPoint.day ? formatFullDay(inspectedPoint.day) : inspectedPoint.label}
              </span>
              <span className="type-caption tabular-nums font-semibold text-foreground">
                {metric === 'tokens' ? `${formatUsageTokens(inspectedPoint.tokens)} tokens` : formatUsageCost(inspectedPoint.cost)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {inspectedPoint.harnesses.length > 0 ? (
                inspectedPoint.harnesses.map((h) => {
                  const colors = harnessColorTokens(h.harnessId);
                  const isFilteredOut = selectedHarnessId != null && selectedHarnessId !== h.harnessId;
                  if (isFilteredOut) return null;
                  const valueLabel = metric === 'tokens'
                    ? formatUsageTokens(h.tokens)
                    : formatUsageCost(h.cost);
                  return (
                    <span
                      key={h.harnessId}
                      className="inline-flex items-center gap-1 rounded-compact-control bg-muted/40 px-1.5 py-0.5 type-micro text-foreground"
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${colors.dot}`} />
                      <span className="text-muted-foreground">{h.displayName}:</span>
                      <span className="tabular-nums font-medium">{valueLabel}</span>
                    </span>
                  );
                })
              ) : (
                <span className="type-micro text-muted-foreground">No recorded activity</span>
              )}
            </div>
          </>
        ) : (
          <span className="type-micro text-muted-foreground">Hover or use arrow keys to inspect daily harness split</span>
        )}
      </div>

      {/* Main Chart Canvas with Reference Grid and Columns */}
      <div
        className="relative flex select-none flex-col justify-end"
        style={{ height: `${height}px` }}
        role="group"
        aria-label={`Daily ${metric} usage chart`}
        onMouseLeave={() => setHoveredIndex(null)}
      >
        {/* Hairline Reference Gridlines */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-end border-b border-border/30 pb-0.5">
          <span className="type-micro tabular-nums text-muted-foreground/60">{maxTickLabel}</span>
        </div>
        <div className="pointer-events-none absolute inset-x-0 top-1/2 flex items-center justify-end border-b border-border/20 pb-0.5">
          <span className="type-micro tabular-nums text-muted-foreground/40">{midTickLabel}</span>
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 border-b border-border" />

        {/* Stacked Columns Container */}
        {(() => {
          const isPeriodShort = chartPoints.length <= 7;
          const isPeriodMedium = chartPoints.length > 7 && chartPoints.length <= 31;
          const isPeriodLong = chartPoints.length > 31;

          const containerWidthClass = isPeriodShort ? 'max-w-[580px] mx-auto w-full' : 'w-full';
          const columnMaxWidth = isPeriodShort
            ? 'max-w-[46px] sm:max-w-[52px]'
            : isPeriodMedium
              ? 'max-w-[14px] sm:max-w-[18px]'
              : 'max-w-[5px] sm:max-w-[6px]';
          const columnGapClass = isPeriodShort
            ? 'gap-2.5 sm:gap-4'
            : isPeriodMedium
              ? 'gap-1 sm:gap-1.5'
              : 'gap-[1px]';

          return (
            <>
              <div className={`relative z-10 mx-auto flex h-full items-end ${columnGapClass} px-1 ${containerWidthClass}`}>
                {chartPoints.map((point, index) => {
                  const isInspected = index === activeIndex;
                  const dayValue = point.value ?? 0;
                  const columnHeightPercent = maximum > 0 && dayValue > 0
                    ? Math.max(4, Math.round((dayValue / maximum) * 100))
                    : 0;

                  return (
                    <div
                      key={point.day ?? point.label}
                      role="button"
                      tabIndex={0}
                      aria-label={`${point.label}: ${metric === 'tokens' ? formatUsageTokens(point.tokens) : formatUsageCost(point.cost)}`}
                      onMouseEnter={() => setHoveredIndex(index)}
                      onFocus={() => setFocusedIndex(index)}
                      onKeyDown={(e) => handleKeyDown(e, index)}
                      className="group/col relative flex h-full flex-1 cursor-pointer flex-col items-center justify-end rounded-t-[4px] transition-colors duration-(--duration-fast) outline-none"
                    >
                      {/* Apple Column Track */}
                      <div
                        className={`absolute inset-x-0 bottom-0 top-0 mx-auto w-full ${columnMaxWidth} rounded-t-[4px] transition-colors duration-(--duration-fast) ${
                          isInspected
                            ? 'bg-muted/40 ring-1 ring-border/50'
                            : 'bg-muted/15 group-hover/col:bg-muted/30'
                        }`}
                        aria-hidden="true"
                      />

                      {/* Column Visual (Zero state vs Stacked Segments) */}
                      {columnHeightPercent === 0 ? (
                        <div
                          className="relative z-10 mb-0.5 h-[2px] w-full rounded-full bg-muted-foreground/30 transition-opacity"
                          style={{ maxWidth: isPeriodLong ? '4px' : isPeriodMedium ? '8px' : '20px' }}
                          aria-hidden="true"
                        />
                      ) : (
                        <div
                          className={`relative z-10 flex w-full ${columnMaxWidth} flex-col-reverse justify-start overflow-hidden rounded-t-[4px] gap-[1px] transition-all duration-(--duration-fast)`}
                          style={{
                            height: `${columnHeightPercent}%`,
                            opacity: hoveredIndex != null && !isInspected ? 0.35 : 1,
                          }}
                          aria-hidden="true"
                        >
                          {point.harnesses.length > 0 ? (
                            point.harnesses.map((harness) => {
                              const colors = harnessColorTokens(harness.harnessId);
                              const harnessVal = metric === 'tokens'
                                ? Math.max(0, harness.tokens)
                                : harness.cost.state === 'unavailable' || harness.cost.amount == null
                                  ? 0
                                  : Math.max(0, harness.cost.amount);

                              const segmentHeightPercent = dayValue > 0
                                ? Math.max(3, Math.round((harnessVal / dayValue) * 100))
                                : 0;

                              if (segmentHeightPercent === 0) return null;

                              const isHighlighted = selectedHarnessId == null || selectedHarnessId === harness.harnessId;

                              return (
                                <div
                                  key={harness.harnessId}
                                  className={`w-full ${colors.bg} transition-opacity duration-(--duration-fast) ${
                                    isHighlighted ? 'opacity-95 hover:opacity-100' : 'opacity-20'
                                  }`}
                                  style={{ height: `${segmentHeightPercent}%` }}
                                />
                              );
                            })
                          ) : (
                            <div className="h-full w-full bg-primary/80" />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Aligned Date Axis Row */}
              <figcaption id={captionId} className={`relative mx-auto mt-2.5 flex items-center justify-between ${columnGapClass} px-1 ${containerWidthClass}`}>
                {chartPoints.map((point, index) => {
                  const isInspected = index === activeIndex;
                  if (isPeriodShort) {
                    const weekday = formatShortWeekday(point.day, point.label);
                    const dayNum = formatDayNumber(point.day, point.label);
                    return (
                      <div
                        key={point.day ?? index}
                        className="flex flex-1 flex-col items-center justify-center transition-colors"
                      >
                        <span className={`type-micro transition-colors ${isInspected ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}>
                          {weekday}
                        </span>
                        <span className={`type-micro tabular-nums transition-colors ${isInspected ? 'font-medium text-foreground' : 'text-muted-foreground/60'}`}>
                          {dayNum}
                        </span>
                      </div>
                    );
                  }
                  if (isPeriodMedium) {
                    const showTick = index === 0 || index === chartPoints.length - 1 || index % 5 === 0;
                    return (
                      <div key={point.day ?? index} className="flex flex-1 flex-col items-center justify-center">
                        {showTick ? (
                          <span className={`type-micro tabular-nums ${isInspected ? 'font-semibold text-foreground' : 'text-muted-foreground/70'}`}>
                            {formatDayNumber(point.day, point.label)}
                          </span>
                        ) : (
                          <span className="h-0.5 w-0.5 rounded-full bg-border/60" />
                        )}
                      </div>
                    );
                  }
                  // 90d
                  const isMonthStart = point.day ? point.day.endsWith('-01') || index === 0 : index === 0;
                  return (
                    <div key={point.day ?? index} className="flex flex-1 flex-col items-center justify-center">
                      {isMonthStart ? (
                        <span className="type-micro font-medium text-muted-foreground">
                          {formatShortWeekday(point.day, point.label)}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </figcaption>
            </>
          );
        })()}
      </div>
    </figure>
  );
}

const HARNESS_ROW_GRID = 'grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] items-center gap-3 px-2.5 py-2';

/**
 * An Apple-grade loading placeholder for the coding harness breakdown list.
 * Mimics battery/distribution rows with circular glyph, title, pill share bar, and metric chips.
 */
export function UsageHarnessListSkeleton({
  count = 3,
}: {
  count?: number;
}): React.JSX.Element {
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
        {Array.from({ length: count }).map((_, i) => (
          <div
            key={i}
            className="grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] items-center gap-3 px-2.5 py-2.5"
          >
            <div className="min-w-0 pr-2 space-y-2">
              <div className="flex items-center gap-2">
                <Skeleton width={8} height={8} radius="rounded" index={i} />
                <Skeleton width={i === 0 ? 95 : i === 1 ? 75 : 105} height={13} radius={1} index={i + 1} />
                <Skeleton width={26} height={10} radius={1} index={i + 2} />
              </div>
              <div className="mt-1 h-1 w-full max-w-[160px]">
                <Skeleton width={i === 0 ? '75%' : i === 1 ? '45%' : '25%'} height={4} radius="rounded" index={i} />
              </div>
            </div>
            <div className="flex justify-end">
              <Skeleton width={24} height={13} radius={1} index={i + 1} />
            </div>
            <div className="flex flex-col items-end gap-1">
              <Skeleton width={52} height={13} radius={1} index={i + 1} />
              <Skeleton width={68} height={9} radius={1} index={i + 2} />
            </div>
            <div className="flex justify-end">
              <Skeleton width={42} height={13} radius={1} index={i + 2} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A dedicated breakdown table displaying usage metrics grouped by coding harness. */
export function UsageHarnessList({
  harnesses,
  metric = 'tokens',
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
  if (loading) {
    return <UsageHarnessListSkeleton />;
  }
  if (harnesses.length === 0) {
    return <div className="px-2 py-3 type-caption text-muted-foreground">{emptyCopy}</div>;
  }

  return (
    <div role="list" aria-label="Usage by coding harness">
      <div className="grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] gap-3 px-2.5 pb-1.5 type-hint normal-case tracking-normal text-muted-foreground">
        <span>Harness</span>
        <span className="text-right">Sessions</span>
        <span className="text-right">Tokens</span>
        <span className="text-right">Cost</span>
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
                <div
                  className={`h-full rounded-full ${colors.bg}`}
                  style={{ width: `${Math.max(4, harness.sharePercentage)}%` }}
                />
              </div>
            </div>
            <span className="shrink-0 text-right type-caption tabular-nums text-muted-foreground">
              {harness.sessionsWithUsage}
            </span>
            <div className="shrink-0 text-right">
              <span className="type-caption tabular-nums text-foreground font-medium">
                {formatUsageTokens(harness.tokens.totalTokens)}
              </span>
              {(harness.tokens.inputTokens > 0 || harness.tokens.outputTokens > 0) && (
                <p className="type-micro text-muted-foreground tabular-nums">
                  {formatUsageTokens(harness.tokens.inputTokens)} in · {formatUsageTokens(harness.tokens.outputTokens)} out
                </p>
              )}
            </div>
            <UsageCostValue cost={harness.cost} className="shrink-0 text-right font-medium" />
          </>
        );

        const className = `${HARNESS_ROW_GRID} rounded-sm transition-colors duration-(--duration-fast) `
          + (onSelectHarness
            ? 'w-full text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring cursor-pointer'
            : '');

        if (onSelectHarness) {
          return (
            <button
              key={harness.id}
              type="button"
              onClick={() => onSelectHarness(harness.id)}
              className={className}
            >
              {content}
            </button>
          );
        }
        return (
          <div key={harness.id} className={className}>
            {content}
          </div>
        );
      })}
    </div>
  );
}

function harnessSummary(harnesses: readonly string[]): string {
  if (harnesses.length === 0) return 'No harness data';
  const visible = harnesses.slice(0, 3).join(' · ');
  return harnesses.length > 3 ? `${visible} +${harnesses.length - 3}` : visible;
}

/** One column grammar for the header and every row, so the two never drift. */
const ROW_GRID = 'grid grid-cols-[minmax(0,1fr)_72px_104px] gap-3 px-2';

function ProjectRow({
  project,
  onSelect,
}: {
  project: UsageProject;
  onSelect?: (projectId: string) => void;
}): React.JSX.Element {
  const content = (
    <>
      <div className="min-w-0">
        <p className="truncate type-caption font-medium text-foreground">{project.name}</p>
        <p className="mt-0.5 truncate type-micro text-muted-foreground" title={project.description ?? harnessSummary(project.harnesses)}>
          {project.description ?? harnessSummary(project.harnesses)}
        </p>
      </div>
      <span className="shrink-0 text-right type-caption tabular-nums text-muted-foreground">{formatUsageTokens(project.tokens.totalTokens)}</span>
      <UsageCostValue cost={project.cost} className="shrink-0 text-right" />
    </>
  );

  // The row is inset from the surrounding text column, so a hover reads as a
  // rounded selection with air around it rather than a band across the modal.
  const className = ROW_GRID + ' items-center py-2 text-left '
    + (onSelect
      ? 'w-full rounded-sm transition-colors duration-(--duration-fast) hover:bg-muted '
        + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
      : '');

  if (onSelect) {
    return <button type="button" onClick={() => onSelect(project.id)} className={className}>{content}</button>;
  }
  return <div className={className}>{content}</div>;
}

/**
 * An Apple-grade loading placeholder for the project breakdown list.
 */
export function UsageProjectListSkeleton({
  count = 3,
  entityLabel = 'Project',
}: {
  count?: number;
  entityLabel?: string;
}): React.JSX.Element {
  return (
    <div role="status" aria-label={`Loading ${entityLabel.toLowerCase()}s`}>
      <span className="sr-only">Loading {entityLabel.toLowerCase()}s…</span>
      <div className={`${ROW_GRID} pb-1.5 type-hint normal-case tracking-normal text-muted-foreground`}>
        <span>{entityLabel}</span>
        <span className="text-right">Tokens</span>
        <span className="text-right">Cost</span>
      </div>
      <div className="divide-y divide-border/20">
        {Array.from({ length: count }).map((_, i) => (
          <div
            key={i}
            className={`${ROW_GRID} items-center py-2.5`}
          >
            <div className="min-w-0 space-y-1.5">
              <Skeleton width={i === 0 ? 120 : i === 1 ? 95 : 135} height={13} radius={1} index={i} />
              <Skeleton width={i === 0 ? 160 : i === 1 ? 110 : 140} height={10} radius={1} index={i + 1} />
            </div>
            <div className="flex justify-end">
              <Skeleton width={54} height={13} radius={1} index={i + 1} />
            </div>
            <div className="flex justify-end">
              <Skeleton width={42} height={13} radius={1} index={i + 2} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A dense, project-only breakdown. No worktree identities are rendered here. */
export function UsageProjectList({
  projects,
  onProjectSelect,
  emptyCopy = 'No project usage in this period.',
  entityLabel = 'Project',
  loading = false,
}: {
  projects: readonly UsageProject[];
  onProjectSelect?: (projectId: string) => void;
  emptyCopy?: string;
  /** A project detail view uses the identical density for its harness rows. */
  entityLabel?: 'Project' | 'Harness';
  loading?: boolean;
}): React.JSX.Element {
  if (loading) {
    return <UsageProjectListSkeleton entityLabel={entityLabel} />;
  }

  if (projects.length === 0) {
    return <div className="px-2 py-3 type-caption text-muted-foreground">{emptyCopy}</div>;
  }

  return (
    <div role="list" aria-label={`Usage by ${entityLabel.toLowerCase()}`}>
      <div className={`${ROW_GRID} pb-1.5 type-hint normal-case tracking-normal text-muted-foreground`}>
        <span>{entityLabel}</span>
        <span className="text-right">Tokens</span>
        <span className="text-right">Cost</span>
      </div>
      {projects.map((project) => (
        <ProjectRow key={project.id} project={project} onSelect={onProjectSelect} />
      ))}
    </div>
  );
}

/** A dense, scannable breakdown by AI model with tokens, cache, share bar, and USD cost. */
export function UsageModelList({
  models,
  emptyCopy = 'No model usage in this period.',
  loading = false,
}: {
  models?: readonly UsageModelSummary[];
  emptyCopy?: string;
  loading?: boolean;
}): React.JSX.Element {
  if (loading) {
    return <UsageHarnessListSkeleton />;
  }
  if (!models || models.length === 0) {
    return <div className="px-2 py-3 type-caption text-muted-foreground">{emptyCopy}</div>;
  }

  return (
    <div role="list" aria-label="Usage by model">
      <div className="grid grid-cols-[minmax(0,1.2fr)_80px_110px_90px] gap-3 px-2.5 pb-1.5 type-hint normal-case tracking-normal text-muted-foreground">
        <span>Model</span>
        <span className="text-right">Sessions</span>
        <span className="text-right">Tokens</span>
        <span className="text-right">Cost</span>
      </div>
      {models.map((model) => (
        <div key={model.id} className={`${HARNESS_ROW_GRID} rounded-sm transition-colors duration-(--duration-fast)`}>
          <div className="min-w-0 pr-2">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-primary/70" />
              <p className="truncate type-caption font-medium text-foreground" title={model.name}>
                {model.name}
              </p>
              <span className="type-micro tabular-nums text-muted-foreground">{model.sharePercentage}%</span>
            </div>
            <p className="mt-0.5 truncate type-micro text-muted-foreground">
              {model.harnesses.length > 0 ? model.harnesses.join(' · ') : 'Direct'}
            </p>
          </div>
          <span className="shrink-0 text-right type-caption tabular-nums text-muted-foreground">
            {model.sessionsWithUsage}
          </span>
          <div className="shrink-0 text-right">
            <span className="type-caption tabular-nums text-foreground font-medium">
              {formatUsageTokens(model.tokens.totalTokens)}
            </span>
            {(model.tokens.inputTokens > 0 || model.tokens.outputTokens > 0) && (
              <p className="type-micro text-muted-foreground tabular-nums">
                {formatUsageTokens(model.tokens.inputTokens)} in · {formatUsageTokens(model.tokens.outputTokens)} out
              </p>
            )}
          </div>
          <UsageCostValue cost={model.cost} className="shrink-0 text-right font-medium" />
        </div>
      ))}
    </div>
  );
}
