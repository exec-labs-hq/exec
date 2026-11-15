import type { UiValue } from './types.js';
import { asRecord, display, isList, readProperty } from './values.js';

const MAX_CATEGORIES = 60;
const MAX_SERIES = 4;
const TARGET_TICKS = 4;

export interface ChartSeries {
  name: string;
  values: number[];
}

export interface ChartModel {
  categories: string[];
  series: ChartSeries[];
  /** Axis labels' positions: the domain runs from `lo` to `hi`, both on a tick. */
  ticks: number[];
  lo: number;
  hi: number;
}

function niceStep(raw: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / magnitude;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * magnitude;
}

/** Tick values that include zero, so bars always grow from a visible baseline. */
export function axisTicks(min: number, max: number): { ticks: number[]; lo: number; hi: number } {
  const low = Math.min(0, min);
  const high = Math.max(0, max);
  if (high === low) return { ticks: [0, 1], lo: 0, hi: 1 };
  const step = niceStep((high - low) / TARGET_TICKS);
  const lo = Math.floor(low / step) * step;
  const hi = Math.ceil(high / step) * step;
  const ticks = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => Number((lo + i * step).toPrecision(12)));
  return { ticks, lo, hi };
}

/** Reads rows of data into plottable series. `y` is one field name or a list of them. Null when nothing can be drawn. */
export function buildChart(data: readonly UiValue[], x: string, y: UiValue): ChartModel | null {
  const fields = (isList(y) ? y : [y]).filter((field): field is string => typeof field === 'string').slice(0, MAX_SERIES);
  const rows = data.slice(0, MAX_CATEGORIES).filter((row) => asRecord(row) !== null);
  if (fields.length === 0 || rows.length === 0) return null;
  const series = fields.map((name) => ({
    name,
    values: rows.map((row) => {
      const value = readProperty(row, name);
      return typeof value === 'number' && Number.isFinite(value) ? value : 0;
    }),
  }));
  const all = series.flatMap((entry) => entry.values);
  return { categories: rows.map((row) => display(readProperty(row, x))), series, ...axisTicks(Math.min(...all), Math.max(...all)) };
}
