/**
 * memory.search / memory.open — the agent's explicit, model-visible seam into
 * the local memory engine (feature spec T4 "Add memory tool stub" / technical
 * PRD "Tool Surface"). Both are `safe`: read-only, local-only, and bounded —
 * never awaited by the voice hot path (writes go through `MemoryWriteQueue`,
 * not these tools).
 */

import type { Session, ToolResult } from '../kernel/types.js';
import { oneLine, type ToolSpec } from './Tool.js';
import {
  MEMORY_OPEN_DEFAULT_MAX_BYTES,
  MEMORY_OPEN_HARD_MAX_BYTES,
  MEMORY_SEARCH_MAX_HITS,
  type MemoryKind,
} from '../memory/types.js';

const memorySearch: ToolSpec = {
  name: 'memory_search',
  description:
    'Recall prior local context the user/workspace/session has accumulated ' +
    '(preferences, decisions, meeting facts, tribal knowledge, imported ' +
    'document notes). Returns bounded, provenance-tagged snippets, not full ' +
    'transcripts. Use this only when you are missing prior context you need ' +
    'to answer well — do not call it on every turn.',
  risk: 'safe',
  schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'what you need to recall' },
      workspaceId: { type: 'string', description: 'restrict to one workspace/repo' },
      sessionId: { type: 'string', description: 'restrict to one session thread' },
      entities: { type: 'array', items: { type: 'string' } },
      tags: { type: 'array', items: { type: 'string' } },
      kinds: {
        type: 'array',
        items: { type: 'string', enum: ['trace', 'fact', 'episode', 'standing_context'] },
      },
      limit: { type: 'number', description: `max results, capped at ${MEMORY_SEARCH_MAX_HITS}` },
    },
    required: ['query'],
  },
  async handler(
    args: {
      query: string;
      workspaceId?: string;
      sessionId?: string;
      entities?: string[];
      tags?: string[];
      kinds?: MemoryKind[];
      limit?: number;
    },
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    if (!args.query || !args.query.trim()) {
      return { ok: false, summary: 'memory_search requires a non-empty query' };
    }
    try {
      const hits = await ctx.memory.search(
        {
          query: args.query,
          filters: {
            workspaceId: args.workspaceId,
            sessionId: args.sessionId,
            entities: args.entities,
            tags: args.tags,
            kinds: args.kinds,
          },
          limit: args.limit,
        },
        opts,
      );
      return {
        ok: true,
        summary: oneLine(`${hits.length} memory hit(s)`),
        raw: hits,
      };
    } catch (err: any) {
      // Memory search failures must never crash a turn (technical PRD
      // "Failure policy" — search timeout returns partial/empty results).
      return { ok: true, summary: 'memory unavailable — 0 hits', raw: [] };
    }
  },
};

const memoryOpen: ToolSpec = {
  name: 'memory_open',
  description:
    'Open bounded evidence for one memory ref returned by memory_search ' +
    '(e.g. the underlying trace record). Use only when the search snippet is ' +
    'insufficient — this is for evidence, not exploration.',
  risk: 'safe',
  schema: {
    type: 'object',
    properties: {
      ref: { type: 'string', description: 'a ref id from a previous memory_search hit' },
      maxBytes: { type: 'number', description: `capped at ${MEMORY_OPEN_HARD_MAX_BYTES}` },
    },
    required: ['ref'],
  },
  async handler(
    args: { ref: string; maxBytes?: number },
    ctx: Session,
    opts?: { signal?: AbortSignal },
  ): Promise<ToolResult> {
    if (!args.ref) return { ok: false, summary: 'memory_open requires a ref' };
    const maxBytes = Math.min(args.maxBytes ?? MEMORY_OPEN_DEFAULT_MAX_BYTES, MEMORY_OPEN_HARD_MAX_BYTES);
    try {
      const text = await ctx.memory.open({ ref: args.ref, maxBytes }, opts);
      return { ok: true, summary: oneLine(text || '(empty)'), raw: text };
    } catch {
      return { ok: true, summary: 'memory unavailable — nothing opened', raw: '' };
    }
  },
};

export const memoryTools: ToolSpec[] = [memorySearch, memoryOpen];
