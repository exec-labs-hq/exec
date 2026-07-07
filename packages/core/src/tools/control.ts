/**
 * Control tools (impl guide §6) — the brain steers the harness by *calling*
 * these, no router, no MCP. They close over the live kernel state (context +
 * undo stack) rather than the per-call Session view.
 *
 *   set_model           switch the brain model mid-session
 *   get_usage           report tokens / cost-fullness / mode / model
 *   set_approval_mode   change the approval policy (plan|assisted|auto|manual)
 *   undo_last           revert the most recent file mutation
 *   load_skill          activate a skill (progressive disclosure, §7)
 */

import type { ApprovalMode } from '../config.js';
import type { ContextManager } from '../kernel/contextManager.js';
import type { SkillRegistry } from '../kernel/registries/SkillRegistry.js';
import type { UndoStack } from '../core/undo.js';
import type { ToolResult } from '../kernel/types.js';
import type { ToolSpec } from './Tool.js';

const MODES: ApprovalMode[] = ['plan', 'assisted', 'auto', 'manual'];

export function makeControlTools(
  context: ContextManager,
  undo: UndoStack,
  skills: SkillRegistry,
): ToolSpec[] {
  const set_model: ToolSpec = {
    name: 'set_model',
    description: 'Switch the model that drives the agent loop for subsequent turns.',
    risk: 'safe',
    schema: {
      type: 'object',
      properties: { model: { type: 'string', description: 'model id, e.g. claude-sonnet-4-6' } },
      required: ['model'],
    },
    async handler(args: { model: string }): Promise<ToolResult> {
      const prev = context.model;
      context.model = args.model;
      return { ok: true, summary: `model: ${prev} → ${args.model}` };
    },
  };

  const get_usage: ToolSpec = {
    name: 'get_usage',
    description: 'Report token usage, context-window fullness, model, and approval mode.',
    risk: 'safe',
    schema: { type: 'object', properties: {} },
    async handler(): Promise<ToolResult> {
      const u = context.usageSnapshot();
      const pct = Math.round(context.fullness() * 100);
      return {
        ok: true,
        summary: `in ${u.inputTokens} / out ${u.outputTokens} tok · ${pct}% full · ${context.model} · ${context.approvalMode}`,
        raw: {
          usage: u,
          fullnessPct: pct,
          model: context.model,
          approvalMode: context.approvalMode,
        },
      };
    },
  };

  const set_approval_mode: ToolSpec = {
    name: 'set_approval_mode',
    description:
      'Change the approval policy: plan (no actions), assisted (confirm irreversible), auto (confirm only the irreversible allowlist), manual (confirm everything). The irreversible floor always holds.',
    risk: 'safe',
    schema: {
      type: 'object',
      properties: { mode: { type: 'string', enum: MODES } },
      required: ['mode'],
    },
    async handler(args: { mode: ApprovalMode }): Promise<ToolResult> {
      if (!MODES.includes(args.mode)) return { ok: false, summary: `invalid mode: ${args.mode}` };
      const prev = context.approvalMode;
      context.approvalMode = args.mode;
      return { ok: true, summary: `approval mode: ${prev} → ${args.mode}` };
    },
  };

  const undo_last: ToolSpec = {
    name: 'undo_last',
    description: 'Revert the most recent file mutation (write_file / edit_file).',
    risk: 'safe',
    schema: { type: 'object', properties: {} },
    async handler(): Promise<ToolResult> {
      const desc = await undo.undoLast();
      return desc ? { ok: true, summary: desc } : { ok: false, summary: 'nothing to undo' };
    },
  };

  const load_skill: ToolSpec = {
    name: 'load_skill',
    description:
      'Activate a skill by name: loads its instructions into context and registers any tools/hooks it contributes. Call before using a skill listed in the system prompt.',
    risk: 'safe',
    schema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'skill name' } },
      required: ['name'],
    },
    async handler(args: { name: string }): Promise<ToolResult> {
      try {
        const body = await skills.activate(args.name);
        return {
          ok: true,
          summary: `skill "${args.name}" loaded\n\n${body}`,
          raw: { skill: args.name },
        };
      } catch (err: any) {
        return { ok: false, summary: `load_skill failed: ${err?.message ?? String(err)}` };
      }
    },
  };

  return [set_model, get_usage, set_approval_mode, undo_last, load_skill];
}
