/**
 * Why a canvas call was invalid, as data the agent can act on.
 * `reason` is a closed list and `field` a short identifier path, so no host, user or sandbox text
 * ever crosses to the agent: native turns the reason into its own fixed copy.
 */
export const INVALID_REASONS = [
  "missing_field",
  "bad_value",
  "unknown_field",
  "unknown_node",
  "jsx_syntax",
  "jsx_error",
  "unknown_icon",
  "unknown_name",
  "unknown_tool",
] as const;
export type InvalidReason = (typeof INVALID_REASONS)[number];

export function isInvalidReason(value: unknown): value is InvalidReason {
  return INVALID_REASONS.includes(value as InvalidReason);
}

const MAX_SEGMENT = 32;
const MAX_FIELD = 64;
/** Keys can be agent-supplied (an unknown argument name), so every segment is reduced to identifier characters. */
export function fieldPath(keys: readonly unknown[]): string | undefined {
  const path = keys
    .map((key) => String(key).replace(/[^A-Za-z0-9_$]/g, "_").slice(0, MAX_SEGMENT))
    .join(".")
    .slice(0, MAX_FIELD);
  return path || undefined;
}

export class CanvasInputError extends Error {
  constructor(
    readonly reason: InvalidReason,
    readonly field?: string,
    message = "Canvas input is invalid",
  ) {
    super(message);
  }
}

/** `Node "x" not found`-style results from the copied tools. Nothing else is classified from free text. */
export function reasonOfResultText(text: unknown): InvalidReason | undefined {
  return typeof text === "string" && /\bnot found\b/i.test(text) ? "unknown_node" : undefined;
}
