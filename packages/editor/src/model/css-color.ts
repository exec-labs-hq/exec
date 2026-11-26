const HEX_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC_RE = /^(?:rgb|hsl)a?\(\s*[-+]?\d*\.?\d+(?:deg|%)?(?:\s*[,\s/]\s*[-+]?\d*\.?\d+(?:deg|%)?){2,3}\s*\)$/i;
const NAMED_RE = /^[a-z]{3,24}$/i;
const CSS_WIDE = new Set(['inherit', 'initial', 'unset', 'revert', 'currentcolor']);

/** True only for a plain hex, rgb/hsl function with numeric arguments, or a named color. */
export function isCssColor(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64) return false;
  if (HEX_RE.test(value) || FUNC_RE.test(value)) return true;
  return NAMED_RE.test(value) && !CSS_WIDE.has(value.toLowerCase());
}
