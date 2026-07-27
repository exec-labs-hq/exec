/**
 * Unified local memory model (feature: local-unified-memory-engine).
 *
 * Every remembered item — a user preference, a meeting fact, a code note, an
 * imported document fragment — is stored as one `MemoryNode` shape plus
 * optional `MemoryEdge`s. The source/scope enums describe where a memory came
 * from and what it applies to; they do not create separate product-specific
 * stores. See `planning/technical-prds/2026-07-10-local-memory-engine.md`.
 */

/** Progressive memory layers (README "Layered Memory OS"). */
export type MemoryKind = 'trace' | 'fact' | 'episode' | 'standing_context';

/** Where a memory originated. No durable `appId` lives here on purpose —
 * volatile app/window context stays runtime metadata or `source.kind = 'screen'`. */
export type MemorySourceKind =
  | 'agent'
  | 'screen'
  | 'meeting'
  | 'tool'
  | 'user'
  | 'code'
  | 'document'
  | 'import';

/** What the memory is scoped to. */
export type MemoryScopeKind = 'user' | 'workspace' | 'session';

export interface MemorySource {
  kind: MemorySourceKind;
  id?: string;
}

export interface MemoryScope {
  kind: MemoryScopeKind;
  userId: string;
  workspaceId?: string;
  sessionId?: string;
}

export interface MemoryNode {
  id: string;
  kind: MemoryKind;
  text: string;
  summary?: string;
  /** Present once a vector index exists; a placeholder embedder can populate
   * this today (see `execm`'s deterministic hashing embedder). */
  embedding?: number[];
  createdAt: number;
  updatedAt: number;
  source: MemorySource;
  scope: MemoryScope;
  entities: string[];
  tags: string[];
  importance: number;
  ttl?: number;
  refs: string[];
  provenance: Record<string, string>;
}

export interface MemoryEdge {
  from: string;
  to: string;
  relation: string;
  weight: number;
  createdAt: number;
}

// --- code index --------------------------------------------------------------

export interface CodeRef {
  id: string;
  workspaceId: string;
  path: string;
  line?: number;
  endLine?: number;
  symbol?: string;
  kind?: 'file' | 'function' | 'class' | 'type' | 'route' | 'config' | 'unknown';
  snippet: string;
  score: number;
  indexFreshness: 'fresh' | 'stale' | 'unknown';
}

// --- tool / client I/O ---------------------------------------------------------

export interface MemorySearchFilters {
  workspaceId?: string;
  sessionId?: string;
  entities?: string[];
  tags?: string[];
  since?: number;
  kinds?: MemoryKind[];
}

export interface MemorySearchInput {
  query: string;
  filters?: MemorySearchFilters;
  limit?: number;
}

export interface MemorySearchHit {
  id: string;
  kind: MemoryKind;
  text: string;
  summary?: string;
  score: number;
  source: MemorySource;
  scope: MemoryScope;
  entities: string[];
  tags: string[];
  refs: string[];
  provenance: Record<string, string>;
}

export interface MemoryWriteJob {
  id: string;
  node: Omit<MemoryNode, 'id' | 'createdAt' | 'updatedAt'>;
  edges?: Array<Omit<MemoryEdge, 'from' | 'createdAt'>>;
  priority: 'low' | 'normal' | 'high';
  epoch?: number;
}

export interface MemoryPatch {
  kind?: MemoryKind;
  text?: string;
  summary?: string | null;
  source?: MemorySource;
  scope?: MemoryScope;
  entities?: string[];
  tags?: string[];
  importance?: number;
  ttl?: number | null;
  refs?: string[];
  provenance?: Record<string, string>;
}

export interface MemoryListInput {
  filters?: MemorySearchFilters;
  limit?: number;
  cursor?: string;
}

export interface MemoryListResult {
  nodes: MemoryNode[];
  nextCursor?: string;
}

export interface MemoryCreateInput {
  node: Omit<MemoryNode, 'id' | 'createdAt' | 'updatedAt'>;
  edges?: Array<Omit<MemoryEdge, 'from' | 'createdAt'>>;
}

export interface CodeSearchInput {
  query: string;
  workspaceId: string;
  mode?: 'path' | 'text' | 'symbol' | 'hybrid';
  limit?: number;
}

// --- hard bounds (technical PRD "Performance / Resource Bounds") --------------

export const MEMORY_SEARCH_MAX_HITS = 8;
export const MEMORY_HIT_MAX_TEXT = 800;
export const CODE_SEARCH_MAX_REFS = 20;
export const CODE_REF_MAX_SNIPPET = 240;
export const MEMORY_OPEN_DEFAULT_MAX_BYTES = 4096;
export const MEMORY_OPEN_HARD_MAX_BYTES = 65536;

export function clampText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}
