/**
 * Hook contract — the extensible policy engine (impl guide §5).
 *
 * In-process and composable: many hooks per event, priority-ordered, results
 * combined by HookRegistry.resolvePreToolUse. The approval policy is just a
 * built-in PreToolUse hook — composable away or layered over.
 */

import type { Session, ToolCall, ToolResult } from '../kernel/types.js';
import type { Risk } from '../tools/Tool.js';

export type HookEvent =
  | 'SessionStart'
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PreCompact'
  | 'TurnEnd'
  | 'Error'
  | 'Notification';

export type HookVerdict =
  | { decision: 'allow' }
  | { decision: 'deny'; reason: string }
  | { decision: 'ask'; prompt?: string }
  | { decision: 'modify'; args: Record<string, unknown> }
  | undefined; // abstain

export interface HookInput {
  /** present for PreToolUse / PostToolUse. */
  call?: ToolCall;
  /** the tool's declared risk class (PreToolUse). */
  risk?: Risk;
  /** present for PostToolUse. */
  result?: ToolResult;
  /** present for UserPromptSubmit. */
  text?: string;
  [k: string]: unknown;
}

export interface Hook {
  event: HookEvent;
  /** lower runs first; default 100. */
  priority?: number;
  run(input: HookInput, ctx: Session): Promise<HookVerdict | void>;
}
