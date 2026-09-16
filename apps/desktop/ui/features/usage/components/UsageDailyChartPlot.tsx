import { harnessColorTokens } from '../model/report.js';
import { chartLayout, formatDayNumber, formatShortWeekday, type UsageChartPoint } from '../model/daily-chart.js';
import type { UsageMetric } from '../model/view.js';
import { formatUsageCost, formatUsageTokens } from '../lib/formatters.js';

export function UsageDailyChartPlot({
  points,
  metric,
  maximum,
  activeIndex,
  hoveredIndex,
  captionId,
  height,
  selectedHarnessId,
  onHover,
  onFocus,
  onNavigate,
}: {
  points: readonly UsageChartPoint[];
  metric: UsageMetric;
  maximum: number;
  activeIndex: number | null;
  hoveredIndex: number | null;
  captionId: string;
  height: number;
  selectedHarnessId: string | null;
  onHover: (index: number | null) => void;
  onFocus: (index: number) => void;
  onNavigate: (event: React.KeyboardEvent, index: number) => void;
}): React.JSX.Element {
  const layout = chartLayout(points.length);
  const maxTickLabel = metric === 'tokens' ? formatUsageTokens(maximum) : `$${maximum.toFixed(2)}`;
  const midTickLabel = metric === 'tokens' ? formatUsageTokens(maximum / 2) : `$${(maximum / 2).toFixed(2)}`;
  return (
    <div
      className="relative flex select-none flex-col justify-end"
      style={{ height: `${height}px` }}
      role="group"
      aria-label={`Daily ${metric} usage chart`}
      onMouseLeave={() => onHover(null)}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-end border-b border-border/30 pb-0.5"><span className="type-micro tabular-nums text-muted-foreground/60">{maxTickLabel}</span></div>
      <div className="pointer-events-none absolute inset-x-0 top-1/2 flex items-center justify-end border-b border-border/20 pb-0.5"><span className="type-micro tabular-nums text-muted-foreground/40">{midTickLabel}</span></div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 border-b border-border" />
      <div className={`relative z-10 mx-auto flex h-full items-end ${layout.columnGapClass} px-1 ${layout.containerWidthClass}`}>
        {points.map((point, index) => (
          <UsageDailyChartColumn
            key={point.day ?? point.label}
            point={point}
            index={index}
            metric={metric}
            maximum={maximum}
            inspected={index === activeIndex}
            dimmed={hoveredIndex !== null && index !== activeIndex}
            selectedHarnessId={selectedHarnessId}
            layout={layout}
            onHover={onHover}
            onFocus={onFocus}
            onNavigate={onNavigate}
          />
        ))}
      </div>
      <figcaption id={captionId} className={`relative mx-auto mt-2.5 flex items-center justify-between ${layout.columnGapClass} px-1 ${layout.containerWidthClass}`}>
        {points.map((point, index) => <UsageDailyChartAxis key={point.day ?? index} point={point} index={index} active={index === activeIndex} layout={layout} length={points.length} />)}
      </figcaption>
    </div>
  );
}

function UsageDailyChartColumn({
  point, index, metric, maximum, inspected, dimmed, selectedHarnessId, layout, onHover, onFocus, onNavigate,
}: {
  point: UsageChartPoint;
  index: number;
  metric: UsageMetric;
  maximum: number;
  inspected: boolean;
  dimmed: boolean;
  selectedHarnessId: string | null;
  layout: ReturnType<typeof chartLayout>;
  onHover: (index: number | null) => void;
  onFocus: (index: number) => void;
  onNavigate: (event: React.KeyboardEvent, index: number) => void;
}): React.JSX.Element {
  const dayValue = point.value ?? 0;
  const height = maximum > 0 && dayValue > 0 ? Math.max(4, Math.round((dayValue / maximum) * 100)) : 0;
  return (
    <div role="button" tabIndex={0} aria-label={`${point.label}: ${metric === 'tokens' ? formatUsageTokens(point.tokens) : formatUsageCost(point.cost)}`} onMouseEnter={() => onHover(index)} onFocus={() => onFocus(index)} onKeyDown={(event) => onNavigate(event, index)} className="group/col relative flex h-full flex-1 cursor-pointer flex-col items-center justify-end rounded-t-[4px] transition-colors duration-(--duration-fast) outline-none">
      <div className={`absolute inset-x-0 bottom-0 top-0 mx-auto w-full ${layout.columnMaxWidth} rounded-t-[4px] transition-colors duration-(--duration-fast) ${inspected ? 'bg-muted/40 ring-1 ring-border/50' : 'bg-muted/15 group-hover/col:bg-muted/30'}`} aria-hidden="true" />
      {height === 0 ? <div className="relative z-10 mb-0.5 h-[2px] w-full rounded-full bg-muted-foreground/30 transition-opacity" style={{ maxWidth: layout.isPeriodLong ? '4px' : layout.isPeriodMedium ? '8px' : '20px' }} aria-hidden="true" /> : (
        <div className={`relative z-10 flex w-full ${layout.columnMaxWidth} flex-col-reverse justify-start overflow-hidden rounded-t-[4px] gap-[1px] transition-all duration-(--duration-fast)`} style={{ height: `${height}%`, opacity: dimmed ? 0.35 : 1 }} aria-hidden="true">
          {point.harnesses.length > 0 ? point.harnesses.map((harness) => <UsageDailyChartSegment key={harness.harnessId} harness={harness} metric={metric} dayValue={dayValue} selected={selectedHarnessId === null || selectedHarnessId === harness.harnessId} />) : <div className="h-full w-full bg-primary/80" />}
        </div>
      )}
    </div>
  );
}

function UsageDailyChartSegment({ harness, metric, dayValue, selected }: { harness: UsageChartPoint['harnesses'][number]; metric: UsageMetric; dayValue: number; selected: boolean }): React.JSX.Element | null {
  const colors = harnessColorTokens(harness.harnessId);
  const value = metric === 'tokens' ? Math.max(0, harness.tokens) : harness.cost.state === 'unavailable' || harness.cost.amount === null ? 0 : Math.max(0, harness.cost.amount);
  const height = dayValue > 0 ? Math.max(3, Math.round((value / dayValue) * 100)) : 0;
  if (height === 0) return null;
  return <div className={`w-full ${colors.bg} transition-opacity duration-(--duration-fast) ${selected ? 'opacity-95 hover:opacity-100' : 'opacity-20'}`} style={{ height: `${height}%` }} />;
}

function UsageDailyChartAxis({ point, index, active, layout, length }: { point: UsageChartPoint; index: number; active: boolean; layout: ReturnType<typeof chartLayout>; length: number }): React.JSX.Element {
  if (layout.isPeriodShort) return <div className="flex flex-1 flex-col items-center justify-center transition-colors"><span className={`type-micro transition-colors ${active ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}>{formatShortWeekday(point.day, point.label)}</span><span className={`type-micro tabular-nums transition-colors ${active ? 'font-medium text-foreground' : 'text-muted-foreground/60'}`}>{formatDayNumber(point.day, point.label)}</span></div>;
  if (layout.isPeriodMedium) {
    const showTick = index === 0 || index === length - 1 || index % 5 === 0;
    return <div className="flex flex-1 flex-col items-center justify-center">{showTick ? <span className={`type-micro tabular-nums ${active ? 'font-semibold text-foreground' : 'text-muted-foreground/70'}`}>{formatDayNumber(point.day, point.label)}</span> : <span className="h-0.5 w-0.5 rounded-full bg-border/60" />}</div>;
  }
  const isMonthStart = point.day ? point.day.endsWith('-01') || index === 0 : index === 0;
  return <div className="flex flex-1 flex-col items-center justify-center">{isMonthStart ? <span className="type-micro font-medium text-muted-foreground">{formatShortWeekday(point.day, point.label)}</span> : null}</div>;
}
