/**
 * WorkdirScopeHook (PreToolUse, priority 10) — impl guide §5.
 *
 * Denies file actions whose path escapes the project root. Runs before the
 * approval policy (lower priority = earlier) so an out-of-scope path is denied
 * outright rather than offered for confirmation.
 */

import { resolve } from 'node:path';
import type { Hook, HookInput, HookVerdict } from '../Hook.js';
import type { Session } from '../../kernel/types.js';

const PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'list_dir']);

export const WorkdirScopeHook: Hook = {
  event: 'PreToolUse',
  priority: 10,
  async run(input: HookInput, ctx: Session): Promise<HookVerdict> {
    const call = input.call;
    if (!call || !PATH_TOOLS.has(call.name)) return undefined;
    const p = call.args.path;
    if (typeof p !== 'string') return undefined;
    const root = resolve(ctx.cwd);
    const target = resolve(ctx.cwd, p);
    if (target !== root && !target.startsWith(root + '/')) {
      return { decision: 'deny', reason: `path escapes project root: ${p}` };
    }
    return undefined;
  },
};
