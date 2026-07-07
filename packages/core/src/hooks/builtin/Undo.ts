/**
 * UndoHook (PreToolUse) — snapshots a file's pre-mutation state into the
 * UndoStack before write_file / edit_file run, so `undo_last` can revert it
 * (build order step 7). Abstains from the verdict (returns undefined); it only
 * records side state.
 */

import { resolve } from 'node:path';
import type { Hook, HookInput, HookVerdict } from '../Hook.js';
import type { Session } from '../../kernel/types.js';
import { UndoStack } from '../../core/undo.js';

const MUTATORS = new Set(['write_file', 'edit_file']);

export function makeUndoHook(stack: UndoStack): Hook {
  return {
    event: 'PreToolUse',
    priority: 20, // after WorkdirScope (10), before ApprovalPolicy (100)
    async run(input: HookInput, ctx: Session): Promise<HookVerdict> {
      const call = input.call;
      if (!call || !MUTATORS.has(call.name)) return undefined;
      const p = call.args.path;
      if (typeof p !== 'string') return undefined;
      const abs = resolve(ctx.cwd, p);
      const before = await UndoStack.capture(abs);
      stack.push({ path: abs, before, label: `${call.name} ${p}` });
      return undefined;
    },
  };
}
