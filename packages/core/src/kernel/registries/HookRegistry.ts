/**
 * HookRegistry — holds hooks per event, runs them priority-ordered, and
 * combines PreToolUse verdicts by the defined resolution (impl guide §5).
 *
 * PreToolUse resolution:
 *   1. any `deny`  → deny (first deny wins, short-circuit)
 *   2. `modify`    → chained in order; each later hook sees prior modifications
 *   3. any `ask`   → ask (with possibly-modified args)
 *   4. else        → allow
 *
 * Floor: an irreversible action cannot be downgraded below `ask` by user hooks.
 */

import type { Hook, HookEvent, HookInput, HookVerdict } from '../../hooks/Hook.js';
import { isIrreversibleAction } from '../../hooks/builtin/ApprovalPolicy.js';
import type { Session } from '../types.js';

export type ResolvedVerdict =
  | { decision: 'allow' }
  | { decision: 'deny'; reason: string }
  | { decision: 'ask'; prompt?: string; args?: Record<string, unknown> }
  | { decision: 'modify'; args: Record<string, unknown> };

export class HookRegistry {
  private byEvent = new Map<HookEvent, Hook[]>();

  register(hook: Hook): void {
    const list = this.byEvent.get(hook.event) ?? [];
    list.push(hook);
    list.sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
    this.byEvent.set(hook.event, list);
  }

  registerAll(hooks: Hook[]): void {
    for (const h of hooks) this.register(h);
  }

  /** Fire void hooks (everything except PreToolUse resolution). */
  async run(event: HookEvent, input: HookInput, ctx: Session): Promise<void> {
    for (const h of this.byEvent.get(event) ?? []) {
      await h.run(input, ctx);
    }
  }

  /** Run + combine all PreToolUse hooks into a single verdict. */
  async resolvePreToolUse(input: HookInput, ctx: Session): Promise<ResolvedVerdict> {
    const hooks = this.byEvent.get('PreToolUse') ?? [];
    let args = { ...(input.call?.args ?? {}) };
    let ask: { prompt?: string } | null = null;

    for (const h of hooks) {
      const scoped: HookInput = { ...input, call: input.call && { ...input.call, args } };
      const v = (await h.run(scoped, ctx)) as HookVerdict;
      if (!v) continue;
      if (v.decision === 'deny') return { decision: 'deny', reason: v.reason };
      if (v.decision === 'modify') args = { ...args, ...v.args };
      if (v.decision === 'ask') ask = { prompt: v.prompt };
    }

    // Floor: irreversible actions must be at least `ask`.
    const floored =
      ask ??
      (isIrreversibleAction({ ...input, call: input.call && { ...input.call, args } }) ? {} : null);

    if (floored) return { decision: 'ask', prompt: floored.prompt, args };
    if (JSON.stringify(args) !== JSON.stringify(input.call?.args ?? {}))
      return { decision: 'modify', args };
    return { decision: 'allow' };
  }
}
