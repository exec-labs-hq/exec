/**
 * Shared kernel types — provider-agnostic conversation, tool, and session
 * contracts. Everything in the kernel/providers/tools/hooks layers agrees on
 * these. Deliberately mirrors the Anthropic block shape so the only provider
 * implemented today maps cheaply; a future provider maps from the same union.
 */

import type { ApprovalMode, VoxConfig } from '../config.js';
import type { MemoryClient } from '../memory/MemoryClient.js';
import type { MemoryScope } from '../memory/types.js';

export type { ApprovalMode };

// --- conversation (provider-agnostic InternalMessage[]) -------------------
export interface TextBlock {
  type: 'text';
  text: string;
}
export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}
export interface ToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}
export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

export interface Message {
  role: 'user' | 'assistant';
  content: string | ContentBlock[];
}

// --- tool calls / results -------------------------------------------------
export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolResult {
  ok: boolean;
  summary: string;
  raw?: unknown;
  /** denied by a hook (deny verdict). */
  denied?: boolean;
  /** user said no at a confirmation gate (ask verdict → no). */
  skipped?: boolean;
  reason?: string;
}

// --- session view passed to tools and hooks -------------------------------
export interface Session {
  readonly cwd: string;
  readonly config: VoxConfig;
  readonly approvalMode: ApprovalMode;
  readonly messages: Message[];
  /** Local memory engine seam (feature: local-unified-memory-engine).
   * Defaults to a `NullMemoryClient` when memory is disabled/unavailable, so
   * tools never need to null-check this. */
  readonly memory: MemoryClient;
  /** This session's default `MemoryScope` for reads/writes that don't
   * override scope explicitly. */
  readonly memoryScope: MemoryScope;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}
