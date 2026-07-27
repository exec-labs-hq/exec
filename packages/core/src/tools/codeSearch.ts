/**
 * code.search — fast local repo orientation over `execm`'s path/text/symbol
 * index (feature spec T8 / technical PRD "Codebase Index"). This is an
 * accelerator, not a source of truth: the agent must still `read`/`grep`
 * before editing, and every hit carries `indexFreshness` so a stale index
 * can never be silently treated as current.
 */

import type { Session, ToolResult } from '../kernel/types.js';
import { oneLine, type ToolSpec } from './Tool.js';
import { CODE_SEARCH_MAX_REFS } from '../memory/types.js';

const codeSearch: ToolSpec = {
  name: 'code_search',
  description:
    'Fast local orientation over an indexed workspace: file paths, grep-like ' +
    'text hits, and known symbols (functions/classes/types). Returns compact ' +
    'refs with a freshness flag — always read the file before editing based ' +
    "on a ref. Falls back to the plain `search` tool's grep if no index exists.",
  risk: 'safe',
  schema: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      workspaceId: { type: 'string', description: 'defaults to the current workspace' },
      mode: { type: 'string', enum: ['path', 'text', 'symbol', 'hybrid'] },
      limit: { type: 'number', description: `capped at ${CODE_SEARCH_MAX_REFS}` },
    },
    required: ['query'],
  },
  async handler(
    args: { query: string; workspaceId?: string; mode?: string; limit?: number },
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    if (!args.query || !args.query.trim()) {
      return { ok: false, summary: 'code_search requires a non-empty query' };
    }
    const workspaceId = args.workspaceId ?? ctx.cwd;
    try {
      const refs = await ctx.memory.codeSearch(
        {
          query: args.query,
          workspaceId,
          mode: args.mode as 'path' | 'text' | 'symbol' | 'hybrid' | undefined,
          limit: args.limit,
        },
        opts,
      );
      return {
        ok: true,
        summary: oneLine(`${refs.length} code ref(s)`),
        raw: refs,
      };
    } catch {
      return { ok: true, summary: 'code index unavailable — 0 refs; use search/grep', raw: [] };
    }
  },
};

export const codeSearchTools: ToolSpec[] = [codeSearch];
