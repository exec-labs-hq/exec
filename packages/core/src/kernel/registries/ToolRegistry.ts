/**
 * ToolRegistry — holds tools by name (later registration overrides earlier:
 * built-in → user → project → skill). Produces the wire specs the provider
 * advertises, and executes a call against the session.
 */

import type { ToolWire } from '../../providers/Provider.js';
import type { ToolSpec, Risk } from '../../tools/Tool.js';
import type { Session, ToolCall, ToolResult } from '../types.js';

export class ToolRegistry {
  private byName = new Map<string, ToolSpec>();

  register(tool: ToolSpec): void {
    this.byName.set(tool.name, tool);
  }

  registerAll(tools: ToolSpec[]): void {
    for (const t of tools) this.register(t);
  }

  get(name: string): ToolSpec | undefined {
    return this.byName.get(name);
  }

  riskOf(name: string): Risk {
    return this.byName.get(name)?.risk ?? 'irreversible';
  }

  /** Wire specs for the provider request. */
  specs(): ToolWire[] {
    return [...this.byName.values()].map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.schema,
    }));
  }

  async execute(
    call: ToolCall,
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    const tool = this.byName.get(call.name);
    if (!tool) return { ok: false, summary: `unknown tool: ${call.name}` };
    try {
      return await tool.handler(call.args, ctx, opts);
    } catch (err: any) {
      return { ok: false, summary: `error: ${err?.message ?? String(err)}` };
    }
  }
}
