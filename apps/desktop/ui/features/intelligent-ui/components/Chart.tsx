import { buildChart } from '../model/chart.js';
import { isList } from '../model/values.js';
import { useInCard } from './surface-context.js';
import { numberOr, text, type Props } from './props.js';

/** One colour per series, all design tokens. A series draws with `currentColor`. */
const SERIES_COLOR = ['text-primary', 'text-success', 'text-warning', 'text-destructive'] as const;
const MAX_LABELS = 8;

function formatTick(value: number, prefix: string, suffix: string): string {
  const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  return `${prefix}${compact}${suffix}`;
}

/** Bar or line chart in plain elements, so its text stays crisp and sizes itself to the column it sits in. */
export function Chart({ props }: { props: Props }): React.JSX.Element | null {
  const inCard = useInCard();
  const model = buildChart(isList(props.data) ? props.data : [], text(props.x), props.y ?? null);
  if (!model) return null;
  const { categories, series, ticks, lo, hi } = model;
  const prefix = text(props.prefix);
  const suffix = text(props.suffix);
  const height = Math.min(320, Math.max(96, numberOr(props.height, 176)));
  const halfSpan = hi / 2 - lo / 2 || 0.5;
  const percent = (value: number): number => ((value / 2 - lo / 2) / halfSpan) * 100;
  const line = props.type === 'line';
  const labelEvery = Math.ceil(categories.length / MAX_LABELS);
  const at = (index: number): number => ((index + 0.5) / categories.length) * 100;
  const maxSpoken = 12;
  const spokenSeries = series.map((entry) => {
    const sample = categories.slice(0, maxSpoken).map((category, i) => `${category} ${prefix}${entry.values[i] ?? 0}${suffix}`).join(', ');
    const more = categories.length > maxSpoken ? `, and ${categories.length - maxSpoken} more` : '';
    return series.length > 1 ? `${entry.name}: ${sample}${more}` : `${sample}${more}`;
  }).join('; ');
  return (
    <figure role="img" aria-label={`${line ? 'Line' : 'Bar'} chart of ${series.map((entry) => entry.name).join(', ')} by ${text(props.x)}: ${spokenSeries}`} className={`flex min-w-0 flex-col gap-1.5 ${inCard ? '' : 'rounded-card border border-border bg-card p-3'}`}>
      <div className="flex gap-2" style={{ height }}>
        <div className="relative w-10 shrink-0" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} className="absolute right-0 translate-y-1/2 text-[10px] tabular-nums text-muted-foreground" style={{ bottom: `${percent(tick)}%` }}>{formatTick(tick, prefix, suffix)}</span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1 border-b border-border">
          {ticks.map((tick) => <div key={tick} className="absolute inset-x-0 border-t border-border" style={{ bottom: `${percent(tick)}%` }} />)}
          {line ? (
            <>
              <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                {series.map((entry, s) => (
                  <polyline key={entry.name} className={SERIES_COLOR[s]} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round"
                    points={entry.values.map((value, i) => `${at(i)},${100 - percent(value)}`).join(' ')} />
                ))}
              </svg>
              {series.map((entry, s) => entry.values.map((value, i) => (
                <span key={`${entry.name}-${i}`} title={`${categories[i]}: ${prefix}${value}${suffix}`} className={`absolute size-2 -translate-x-1/2 translate-y-1/2 rounded-pill bg-current ${SERIES_COLOR[s]}`} style={{ left: `${at(i)}%`, bottom: `${percent(value)}%` }} />
              )))}
            </>
          ) : (
            <div className="absolute inset-0 flex">
              {categories.map((category, i) => (
                <div key={`${category}-${i}`} className="relative min-w-0 flex-1">
                  <div className="absolute inset-y-0 inset-x-[12%] flex gap-px">
                    {series.map((entry, s) => {
                      const value = entry.values[i] ?? 0;
                      return (
                        <div key={entry.name} className="relative min-w-px flex-1" title={`${category}: ${prefix}${value}${suffix}`}>
                          <div className={`absolute inset-x-0 rounded-t-compact-control bg-current ${SERIES_COLOR[s]}`} style={{ bottom: `${percent(Math.min(value, 0))}%`, height: `${(Math.abs(value / 2) / halfSpan) * 100}%` }} />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="flex pl-12" aria-hidden="true">
        {categories.filter((_, i) => i % labelEvery === 0).map((category, s) => <span key={`${category}-${s}`} className="min-w-0 flex-1 truncate text-center text-[10.5px] text-muted-foreground">{category}</span>)}
      </div>
      {series.length > 1 && (
        <figcaption className="flex flex-wrap gap-x-3 gap-y-1 pl-12 text-[11px] text-muted-foreground">
          {series.map((entry, s) => <span key={entry.name} className="inline-flex items-center gap-1.5"><span className={`size-2 rounded-pill bg-current ${SERIES_COLOR[s]}`} />{entry.name}</span>)}
        </figcaption>
      )}
    </figure>
  );
}
