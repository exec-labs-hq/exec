/**
 * ApprovalPolicyHook (PreToolUse, priority 100) — impl guide §5.
 *
 * Implements the voice approval modes and the irreversible allowlist. This is
 * the only "policy", and it's just a hook: composable away or layered over.
 *
 *   plan     — never act: every tool call denied (read-only planning).
 *   manual   — confirm every tool call.
 *   assisted — auto-allow safe/reversible; confirm irreversible. (default)
 *   auto     — auto-allow everything EXCEPT the irreversible allowlist.
 *
 * The irreversible allowlist (delete/push/deploy/send/install/payment/
 * perm-change) always returns `ask`, regardless of mode. The kernel enforces
 * this as a floor a user hook cannot downgrade.
 */

import type { Hook, HookInput, HookVerdict } from '../Hook.js';
import type { Session } from '../../kernel/types.js';
import { buildPermissionPrompt } from '../../prompts/index.js';

const ALLOWLIST =
  /\b(rm|rmdir|unlink|delete|destroy|push|deploy|publish|send|install|npm i|pnpm add|yarn add|pip install|chmod|chown|payment|charge|sudo)\b/i;

/** Does this call touch an always-confirm action? */
export function isIrreversibleAction(input: HookInput): boolean {
  if (input.risk === 'irreversible') {
    // bash specifically: only flag when the command hits the allowlist.
    if (input.call?.name === 'bash') {
      return ALLOWLIST.test(String(input.call.args.command ?? ''));
    }
    return true;
  }
  const blob = JSON.stringify(input.call?.args ?? {});
  return ALLOWLIST.test(blob);
}

export const ApprovalPolicyHook: Hook = {
  event: 'PreToolUse',
  priority: 100,
  async run(input: HookInput, ctx: Session): Promise<HookVerdict> {
    const mode = ctx.approvalMode;
    const irreversible = isIrreversibleAction(input);
    const name = input.call?.name ?? 'tool';

    if (mode === 'plan') {
      return { decision: 'deny', reason: 'plan mode: no actions taken' };
    }
    if (irreversible) {
      return { decision: 'ask', prompt: buildPermissionPrompt({ toolName: name, irreversible }) };
    }
    if (mode === 'manual') {
      return { decision: 'ask', prompt: buildPermissionPrompt({ toolName: name }) };
    }
    // assisted + auto: safe/reversible auto-allow.
    return { decision: 'allow' };
  },
};
