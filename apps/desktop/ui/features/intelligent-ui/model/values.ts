import type { UiValue } from './types.js';

/** Raised for anything the view language refuses to evaluate. The caller drops the one element involved. */
export class UiExprError extends Error {}

const isObject = (value: UiValue | undefined): value is { [key: string]: UiValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A JSON-shaped object with no prototype, so `__proto__` and `constructor` are ordinary keys. */
export const plainObject = (): { [key: string]: UiValue } => Object.create(null) as { [key: string]: UiValue };

export function truthy(value: UiValue | undefined): boolean {
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  return !(value === false || value === null || value === undefined || value === '');
}

/** Text a value is shown as. Numbers drop float noise, so `0.1 + 0.2` reads `0.3`. */
export function display(value: UiValue | undefined): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 1e10) / 1e10) : '-';
  if (typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(display).join(', ');
  return '';
}

/** Member access that can only reach own data: array and string length, array index, own object keys. */
export function readProperty(target: UiValue | undefined, key: UiValue | undefined): UiValue {
  if ((Array.isArray(target) || typeof target === 'string') && key === 'length') return target.length;
  if (Array.isArray(target) && typeof key === 'number') return target[key] ?? null;
  if (isObject(target) && typeof key === 'string' && Object.hasOwn(target, key)) return target[key] ?? null;
  return null;
}

export const isList = (value: UiValue | undefined): value is UiValue[] => Array.isArray(value);
export const asRecord = (value: UiValue | undefined): { [key: string]: UiValue } | null => (isObject(value) ? value : null);
