import type { InvalidReason } from "./invalid-input";

/**
 * Runs inside the render sandbox, where an error's text must never leave. Only this closed
 * classification does: a reason, plus the one undefined identifier when that is the whole problem.
 */
export function classifyRenderError(error: unknown): { reason: InvalidReason; field?: string } {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  if (name === "SyntaxError") return { reason: "jsx_syntax" };
  if (/^Icon ".*" not found$|^<Icon> requires a name/.test(message)) return { reason: "unknown_icon" };
  // QuickJS quotes the identifier, V8 does not.
  const undefinedName = /^'?([A-Za-z_$][A-Za-z0-9_$]{0,31})'? is not defined$/.exec(message);
  if (name === "ReferenceError" && undefinedName)
    return { reason: "unknown_name", field: undefinedName[1] };
  return { reason: "jsx_error" };
}
