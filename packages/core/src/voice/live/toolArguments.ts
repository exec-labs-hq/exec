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

/** The lesson title, from arguments that may be incomplete. `null` until it has been written. */
export function titleOf(partial: string): string | null {
  const match = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(partial);
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return null;
  }
}

export const failureOutput = (error: string): string => JSON.stringify({ ok: false, error });
