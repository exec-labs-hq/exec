import { useState } from 'react';

import { SettingsGroup, SettingsSegmented } from '../../settings/primitives/public.js';
import { formatCost, formatDay, formatTokens } from '../lib/format.js';
import { harnessColor } from '../model/harness-color.js';
import { amountValue, type UsageAmount, type UsageMetric, type UsageSummary } from '../model/summarize.js';

const METRICS: ReadonlyArray<{ value: UsageMetric; label: string }> = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'cost', label: 'Cost' },
];

/** Width of one day's slot in the chart's own coordinates; the bar fills most of it. */
const SLOT = 10;
const BAR = 7;

export function formatMetric(amount: UsageAmount, metric: UsageMetric): string {
  return metric === 'tokens'
    ? formatTokens(amount.tokens)
    : formatCost(amount.costUsd, amount.unpricedTokens > 0);
}

export function UsageChart({
  summary,
  metric,
  onMetricChange,
}: {
  summary: UsageSummary;
  metric: UsageMetric;
  onMetricChange: (metric: UsageMetric) => void;
}): React.JSX.Element {
  const { days } = summary;
  const [hovered, setHovered] = useState<number | null>(null);
  const peak = Math.max(...days.map((day) => amountValue(day.total, metric)), 0);
  const active = days[hovered ?? days.length - 1];
  const harnesses = summary.harnesses.filter((harness) => amountValue(harness, metric) > 0);
  const first = days[0];
  const middle = days[Math.floor(days.length / 2)];
  const last = days[days.length - 1];

  return (
    <SettingsGroup
      title="Daily usage"
      action={<SettingsSegmented value={metric} options={METRICS} onChange={onMetricChange} ariaLabel="Chart metric" />}
    >
      {peak === 0 ? (
        <p className="px-3.5 py-6 type-caption text-muted-foreground">
          No priced usage in this period. Switch to tokens to see activity.
        </p>
      ) : (
        <figure className="px-3.5 pb-3 pt-3" onMouseLeave={() => setHovered(null)}>
          {active && (
            <p className="mb-3 flex items-baseline gap-2 type-caption tabular-nums text-muted-foreground" aria-live="polite">
              <span className="font-medium text-foreground">{formatDay(active.day)}</span>{' '}
              <span>{formatMetric(active.total, metric)}</span>
            </p>
          )}
          <svg
            role="group"
            aria-label={`Daily ${metric} usage`}
            viewBox={`0 0 ${days.length * SLOT} 100`}
            preserveAspectRatio="none"
            className="block h-36 w-full"
          >
            <line x1="0" x2={days.length * SLOT} y1="99.5" y2="99.5" className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            {days.map((day, index) => {
              let floor = 100;
              return (
                <g key={day.day}>
                  {index === (hovered ?? days.length - 1) && (
                    <rect x={index * SLOT} y="0" width={SLOT} height="100" className="fill-muted/50" />
                  )}
                  {day.segments.map((segment) => {
                    const height = (amountValue(segment, metric) / peak) * 98;
                    floor -= height;
                    return height > 0 ? (
                      <rect
                        key={segment.harnessId}
                        x={index * SLOT + (SLOT - BAR) / 2}
                        y={floor}
                        width={BAR}
                        height={height}
                        className={harnessColor(segment.harnessId).fill}
                      />
                    ) : null;
                  })}
                  <rect
                    x={index * SLOT}
                    y="0"
                    width={SLOT}
                    height="100"
                    fill="transparent"
                    tabIndex={0}
                    role="img"
                    aria-label={`${formatDay(day.day)}: ${formatMetric(day.total, metric)}`}
                    className="outline-none focus-visible:stroke-ring"
                    onMouseEnter={() => setHovered(index)}
                    onFocus={() => setHovered(index)}
                  />
                </g>
              );
            })}
          </svg>
          <figcaption className="mt-1.5 flex justify-between type-micro tabular-nums text-muted-foreground">
            <span>{first && formatDay(first.day)}</span>
            <span>{middle && formatDay(middle.day)}</span>
            <span>{last && formatDay(last.day)}</span>
          </figcaption>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
            {harnesses.map((harness) => (
              <li key={harness.id} className="flex items-center gap-1.5 type-hint normal-case tracking-normal text-muted-foreground">
                <span className={`size-2 rounded-full ${harnessColor(harness.id).bg}`} aria-hidden="true" />
                {harness.name}
              </li>
            ))}
          </ul>
        </figure>
      )}
    </SettingsGroup>
  );
}
