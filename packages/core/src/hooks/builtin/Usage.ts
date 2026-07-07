/**
 * UsageHook (PostToolUse) — impl guide §5.
 *
 * Feeds the HUD: counts tool activity per turn. Token/cost/context-fullness
 * accounting lives in ContextManager (fed from provider `usage` events); this
 * hook tracks the action side (how many tools ran, and the last one).
 */

import type { Hook, HookInput } from '../Hook.js';

export interface ToolActivity {
  calls: number;
  failures: number;
  lastTool: string;
}

export function makeUsageHook(activity: ToolActivity): Hook {
  return {
    event: 'PostToolUse',
    priority: 100,
    async run(input: HookInput): Promise<void> {
      if (!input.call) return;
      activity.calls += 1;
      activity.lastTool = input.call.name;
      if (input.result && input.result.ok === false) activity.failures += 1;
    },
  };
}
