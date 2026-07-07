/**
 * Tool contract (impl guide §6). A tool is a name + JSON schema + risk class +
 * handler. `risk` is read by ApprovalPolicyHook to decide when to confirm.
 * Tools are composable: built-ins register first, then user/project tools and
 * skill-contributed tools override by name.
 */

import type { Session, ToolResult } from '../kernel/types.js';

export type Risk = 'safe' | 'reversible' | 'irreversible';

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool input (the `input_schema` sent to the model). */
  schema: Record<string, unknown>;
  risk: Risk;
  handler(args: any, ctx: Session, opts?: { signal?: AbortSignal }): Promise<ToolResult>;
}

/** One-line clamp for tool-result summaries used in narration refs. */
export function oneLine(s: string, max = 200): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}
