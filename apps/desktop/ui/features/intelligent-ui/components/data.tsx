import type { UiValue } from '../model/types.js';
import { asRecord, display, isList, readProperty } from '../model/values.js';
import { TONE_TEXT, numberOr, text, tone, type Props } from './props.js';

const MAX_COLUMNS = 12;
const MAX_ROWS = 200;
const FILL = {
  default: 'bg-primary', muted: 'bg-muted-foreground', accent: 'bg-primary',
  success: 'bg-success', warning: 'bg-warning', danger: 'bg-destructive',
} as const;

export function Stat({ props }: { props: Props }): React.JSX.Element {
  const hint = text(props.hint);
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-card border border-border bg-card px-3 py-2.5">
      <span className="truncate text-[11.5px] text-muted-foreground">{text(props.label)}</span>
      <span className={`truncate text-[19px] font-semibold leading-tight tabular-nums ${TONE_TEXT[tone(props.tone)]}`}>{text(props.value)}</span>
      {hint && <span className="truncate text-[11.5px] text-muted-foreground">{hint}</span>}
    </div>
  );
}

export function Progress({ props }: { props: Props }): React.JSX.Element {
  const max = Math.max(numberOr(props.max, 100), 1e-9);
  const value = Math.min(max, Math.max(0, numberOr(props.value, 0)));
  const label = text(props.label);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {label && (
        <div className="flex items-baseline justify-between gap-2 text-[12px]">
          <span className="truncate text-foreground">{label}</span>
          <span className="tabular-nums text-muted-foreground">{Math.round((value / max) * 100)}%</span>
        </div>
      )}
      <div role="progressbar" aria-label={label || 'Progress'} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className="h-1.5 overflow-hidden rounded-pill bg-muted">
        <div className={`h-full rounded-pill transition-[width] duration-(--duration-medium) ${FILL[tone(props.tone)]}`} style={{ width: `${(value / max) * 100}%` }} />
      </div>
    </div>
  );
}

interface Column {
  key: string;
  label: string;
}

const columnsOf = (value: UiValue | undefined): Column[] => (isList(value) ? value : []).slice(0, MAX_COLUMNS).flatMap((entry) => {
  if (typeof entry === 'string' || typeof entry === 'number') return [{ key: String(entry), label: String(entry) }];
  const record = asRecord(entry);
  const key = record ? readProperty(record, 'key') : null;
  return typeof key === 'string' ? [{ key, label: display(readProperty(record, 'label')) || key }] : [];
});

/** A cell from an object row by column key, or from a list row by column position. */
const cellOf = (row: UiValue, column: Column, position: number): UiValue => (isList(row) ? row[position] ?? null : readProperty(row, column.key));

export function DataTable({ props }: { props: Props }): React.JSX.Element | null {
  const columns = columnsOf(props.columns);
  const rows = (isList(props.rows) ? props.rows : []).slice(0, MAX_ROWS);
  if (columns.length === 0) return null;
  // A column of numbers lines up on its right edge, header included.
  const numeric = columns.map((column, position) => rows.length > 0 && rows.every((row) => typeof cellOf(row, column, position) === 'number'));
  return (
    <div className="max-w-full overflow-x-auto rounded-card border border-border">
      <table className="w-full border-collapse text-[12.5px]">
        <thead>
          <tr className="bg-muted/50">
            {columns.map((column, position) => <th key={column.key} scope="col" className={`whitespace-nowrap px-3 py-1.5 text-[11.5px] font-medium text-muted-foreground ${numeric[position] ? 'text-right' : 'text-left'}`}>{column.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-border">
              {columns.map((column, position) => {
                const cell = cellOf(row, column, position);
                return <td key={column.key} className={`px-3 py-1.5 align-top text-foreground ${numeric[position] ? 'text-right tabular-nums' : ''}`}>{typeof cell === 'boolean' ? (cell ? 'Yes' : 'No') : display(cell)}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
