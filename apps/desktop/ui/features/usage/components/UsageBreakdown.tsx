import { useState } from 'react';

import { SettingsGroup, SettingsSegmented } from '../../settings/primitives/public.js';
import { formatShare } from '../lib/format.js';
import { harnessColor } from '../model/harness-color.js';
import { amountValue, type UsageMetric, type UsageRow, type UsageSummary } from '../model/summarize.js';
import { formatMetric } from './UsageChart.js';

type View = 'harnesses' | 'models';

const VIEWS: ReadonlyArray<{ value: View; label: string }> = [
  { value: 'harnesses', label: 'Agents' },
  { value: 'models', label: 'Models' },
];

function Row({ row, metric, whole, view }: { row: UsageRow; metric: UsageMetric; whole: number; view: View }): React.JSX.Element {
  const value = amountValue(row, metric);
  const unpriced = metric === 'cost' && value === 0 && row.unpricedTokens > 0;
  const width = whole > 0 ? Math.max(2, (value / whole) * 100) : 0;
  return (
    <li className="px-3.5 py-2.5">
      <p className="flex items-baseline justify-between gap-3">
        <span className="truncate type-caption font-medium text-foreground">{row.name}</span>
        <span className="shrink-0 type-caption tabular-nums text-foreground">
          {unpriced ? '—' : formatMetric(row, metric)}
          <span className="ml-2 inline-block w-9 text-right text-muted-foreground">{formatShare(value, whole)}</span>
        </span>
      </p>
      <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <span
          className={`block h-full rounded-full ${view === 'harnesses' ? harnessColor(row.id).bg : 'bg-chart-fallback'}`}
          style={{ width: `${width}%` }}
        />
      </span>
    </li>
  );
}

export function UsageBreakdown({ summary, metric }: { summary: UsageSummary; metric: UsageMetric }): React.JSX.Element {
  const [view, setView] = useState<View>('harnesses');
  const rows = view === 'harnesses' ? summary.harnesses : summary.models;
  const whole = rows.reduce((sum, row) => sum + amountValue(row, metric), 0);
  return (
    <SettingsGroup
      title="Breakdown"
      action={<SettingsSegmented value={view} options={VIEWS} onChange={setView} ariaLabel="Breakdown by" />}
    >
      <ul className="divide-y divide-border">
        {rows.map((row) => <Row key={row.id} row={row} metric={metric} whole={whole} view={view} />)}
      </ul>
    </SettingsGroup>
  );
}
