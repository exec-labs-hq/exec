/** Pure parsing of model function arguments and safe failure answers. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseArguments(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = raw.trim() === '' ? {} : JSON.parse(raw);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export const failureOutput = (error: string): string => JSON.stringify({ ok: false, error });
