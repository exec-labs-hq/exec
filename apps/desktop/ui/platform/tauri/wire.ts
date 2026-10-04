/**
 * Strict readers for daemon responses. Each throws `<label> is malformed.`
 * instead of letting a wrong shape reach the interface as `undefined`.
 */

export function wireRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${label} is malformed.`);
  return value as Record<string, unknown>;
}

export function wireArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} is malformed.`);
  return value;
}

export function wireText(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} is malformed.`);
  return value;
}

/** `null` and an absent field both read as `null`. */
export function wireNullableText(value: unknown, label: string): string | null {
  return value === null || value === undefined ? null : wireText(value, label);
}

export function wireFlag(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} is malformed.`);
  return value;
}

/** A non-negative integer. */
export function wireCount(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new Error(`${label} is malformed.`);
  return value;
}

/** `null` and an absent field both read as `null`. */
export function wireNullableCount(value: unknown, label: string): number | null {
  return value === null || value === undefined ? null : wireCount(value, label);
}

export function wireOneOf<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value === 'string' && values.includes(value as T)) return value as T;
  throw new Error(`${label} is malformed.`);
}
