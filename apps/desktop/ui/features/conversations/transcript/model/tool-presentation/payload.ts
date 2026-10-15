/** Guard against a maliciously or accidentally self-nesting payload. */
const MAX_UNWRAP_DEPTH = 6;

/** Small objects read better on one line than spread over four. */
const COMPACT_JSON_LIMIT = 72;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parse only when the result is structured.
 *
 * `JSON.parse('"a"')` and `JSON.parse('12')` succeed but tell us nothing, and
 * treating them as structure would strip meaning from ordinary text.
 */
function parseStructured(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/** Pull the text out of a vendor content envelope, if that is what this is. */
function envelopeText(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => (isRecord(entry) && typeof entry.text === 'string' ? entry.text : undefined))
      .filter((entry): entry is string => entry !== undefined);
    return parts.length > 0 ? parts.join('\n') : undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const key of ['content', 'output', 'result', 'stdout', 'text']) {
    const nested = value[key];
    if (typeof nested === 'string') return nested;
    if (Array.isArray(nested)) {
      const joined = envelopeText(nested);
      if (joined !== undefined) return joined;
    }
  }
  return undefined;
}

/**
 * Strip transport layers until something meaningful is left.
 *
 * This returns the innermost *value*, not a string, because callers that need to
 * inspect structure must not have to re-parse what was just parsed.
 */
function peel(value: unknown, depth = 0): unknown {
  if (depth >= MAX_UNWRAP_DEPTH) return value;
  if (typeof value === 'string') {
    const structured = parseStructured(value);
    return structured === undefined ? value : peel(structured, depth + 1);
  }
  const inner = envelopeText(value);
  if (inner !== undefined) return peel(inner, depth + 1);
  return value;
}

function stringify(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    const compact = JSON.stringify(value);
    if (compact !== undefined && compact.length <= COMPACT_JSON_LIMIT) return compact;
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    // Cyclic or otherwise unserialisable. Say so rather than throwing mid-render.
    return 'This content could not be displayed.';
  }
}

/** Reduce a payload to the most human form available. */
export function unwrapPayload(value: unknown): string {
  const core = peel(value);
  return typeof core === 'string' ? core : stringify(core);
}

/** Find the message a failed tool is trying to report. */
export function extractFailureText(value: unknown): string {
  const core = peel(value);
  const named = findFailureText(value);
  if (named) return named;
  return (typeof core === 'string' ? core : stringify(core)).trim();
}

/** Preserve named errors before a vendor envelope discards sibling fields. */
export function findFailureText(value: unknown, depth = 0): string | null {
  if (depth >= MAX_UNWRAP_DEPTH) return null;
  if (typeof value === 'string') {
    const structured = parseStructured(value);
    return structured === undefined ? null : findFailureText(structured, depth + 1);
  }
  if (!isRecord(value)) {
    const inner = envelopeText(value);
    return inner === undefined ? null : findFailureText(inner, depth + 1);
  }
  for (const key of ['error', 'stderr', 'message', 'detail']) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    const nested = findFailureText(candidate, depth + 1);
    if (nested) return nested;
  }
  const inner = envelopeText(value);
  return inner === undefined ? null : findFailureText(inner, depth + 1);
}
