import type { UiValue } from './types.js';
import { MAX_TEXT_PROP, UiExprError, boundedText, checkedDisplay, display, isList, readProperty, truthy } from './values.js';

type Builtin = (...args: UiValue[]) => UiValue;

const MAX_RANGE = 1_000;
const MAX_DIGITS = 10;

function num(value: UiValue | undefined, fn: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new UiExprError(`${fn} needs a number`);
  return value;
}

function list(value: UiValue | undefined, fn: string): UiValue[] {
  if (!isList(value)) throw new UiExprError(`${fn} needs a list`);
  return value;
}

/** Numbers from either a list argument or the argument list itself, so `max(a, b)` and `max(prices)` both work. */
function numbers(args: UiValue[], fn: string): number[] {
  const source = args.length === 1 && isList(args[0]) ? args[0] : args;
  return source.map((value) => num(value, fn));
}

const digits = (value: UiValue | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_DIGITS, Math.max(0, Math.trunc(value))) : fallback;

function formatNumber(value: number, options: Intl.NumberFormatOptions): string {
  try {
    return new Intl.NumberFormat(undefined, options).format(value);
  } catch {
    throw new UiExprError('Unsupported number format');
  }
}

function shift(value: number, places: number, mode: 'round' | 'floor' | 'ceil'): number {
  const factor = 10 ** places;
  const scaled = value * factor;
  if (!Number.isFinite(scaled)) return value;
  return Math[mode](scaled) / factor;
}

function sortRows(rows: UiValue, key: UiValue, direction: UiValue): UiValue[] {
  const name = display(key);
  const sign = direction === 'desc' ? -1 : 1;
  const read = (row: UiValue): UiValue => readProperty(row, name);
  return [...list(rows, 'sortBy')].sort((a, b) => {
    const left = read(a);
    const right = read(b);
    if (typeof left === 'number' && typeof right === 'number') return (left - right) * sign;
    return display(left).localeCompare(display(right)) * sign;
  });
}

/** The only functions an expression can call. All are pure, bounded, and free of side effects. */
export const BUILTINS: Readonly<Record<string, Builtin>> = Object.assign(Object.create(null) as Record<string, Builtin>, {
  round: (x: UiValue, d: UiValue) => shift(num(x, 'round'), digits(d, 0), 'round'),
  floor: (x: UiValue, d: UiValue) => shift(num(x, 'floor'), digits(d, 0), 'floor'),
  ceil: (x: UiValue, d: UiValue) => shift(num(x, 'ceil'), digits(d, 0), 'ceil'),
  abs: (x: UiValue) => Math.abs(num(x, 'abs')),
  pow: (x: UiValue, y: UiValue) => num(x, 'pow') ** num(y, 'pow'),
  sqrt: (x: UiValue) => Math.sqrt(num(x, 'sqrt')),
  clamp: (x: UiValue, lo: UiValue, hi: UiValue) => Math.min(num(hi, 'clamp'), Math.max(num(lo, 'clamp'), num(x, 'clamp'))),
  min: (...args: UiValue[]) => { const values = numbers(args, 'min'); return values.length === 0 ? 0 : Math.min(...values); },
  max: (...args: UiValue[]) => { const values = numbers(args, 'max'); return values.length === 0 ? 0 : Math.max(...values); },
  sum: (...args: UiValue[]) => numbers(args, 'sum').reduce((total, value) => total + value, 0),
  avg: (...args: UiValue[]) => {
    const values = numbers(args, 'avg');
    return values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;
  },
  len: (x: UiValue) => (typeof x === 'string' || isList(x) ? x.length : 0),
  range: (a: UiValue, b: UiValue) => {
    const [from, to] = b === undefined ? [0, num(a, 'range')] : [num(a, 'range'), num(b, 'range')];
    const count = Math.min(MAX_RANGE, Math.max(0, Math.ceil(to - from)));
    return Array.from({ length: count }, (_, index) => from + index);
  },
  join: (items: UiValue, separator: UiValue) => {
    const sep = typeof separator === 'string' ? boundedText(separator) : ', ';
    let out = '';
    for (const [i, item] of list(items, 'join').entries()) {
      const piece = (i > 0 ? sep : '') + checkedDisplay(item);
      if (out.length + piece.length > MAX_TEXT_PROP) throw new UiExprError('Text is too long');
      out += piece;
    }
    return out;
  },
  includes: (haystack: UiValue, needle: UiValue) => (
    typeof haystack === 'string' ? haystack.includes(display(needle)) : list(haystack, 'includes').includes(needle)
  ),
  pluck: (rows: UiValue, key: UiValue) => list(rows, 'pluck').map((row) => readProperty(row, display(key))),
  sortBy: sortRows,
  filterBy: (rows: UiValue, key: UiValue, value: UiValue) => (
    list(rows, 'filterBy').filter((row) => (value === undefined ? truthy(readProperty(row, display(key))) : readProperty(row, display(key)) === value))
  ),
  upper: (x: UiValue) => boundedText(checkedDisplay(x).toUpperCase()),
  lower: (x: UiValue) => boundedText(checkedDisplay(x).toLowerCase()),
  fixed: (x: UiValue, d: UiValue) => num(x, 'fixed').toFixed(digits(d, 2)),
  number: (x: UiValue, d: UiValue) => formatNumber(num(x, 'number'), { maximumFractionDigits: digits(d, 2) }),
  money: (x: UiValue, currency: UiValue, d: UiValue) => {
    const amount = num(x, 'money');
    const max = digits(d, 2);
    return formatNumber(amount, {
      style: 'currency',
      currency: typeof currency === 'string' ? currency.toUpperCase() : 'USD',
      maximumFractionDigits: max,
      minimumFractionDigits: Number.isInteger(amount) ? 0 : Math.min(2, max),
    });
  },
  percent: (x: UiValue, d: UiValue) => formatNumber(num(x, 'percent'), { style: 'percent', maximumFractionDigits: digits(d, 0) }),
} satisfies Record<string, Builtin>);
