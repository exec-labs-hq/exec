/**
 * Brain provider interface — the extension seam (impl guide §3).
 *
 * Conversation is held provider-agnostically as Message[] (kernel/types). A
 * provider streams normalized ProviderEvents toward the canonical schema; the
 * agent loop turns those into CanonicalEvents. Adding a provider later needs
 * only a new Provider impl — nothing else changes.
 */

import type { Message } from '../kernel/types.js';

export interface ModelInfo {
  id: string;
  label?: string;
  note?: string;
  /** rough context-window size in tokens, for the usage ring. */
  contextWindow?: number;
}

/** Wire form of a tool the provider advertises to the model. */
export interface ToolWire {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolWire[];
  thinking?: boolean;
  thinkingBudget?: number;
  /** Opaque local conversation identifier; never an auth/device session id. */
  threadId?: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

export type ProviderEvent =
  | { kind: 'reasoning'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | {
      kind: 'usage';
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
    };

export interface Provider {
  id: string;
  listModels(): Promise<ModelInfo[]>;
  /** cheap 1-token probe that the key/auth works. */
  validateKey(): Promise<boolean>;
  stream(req: ChatRequest): AsyncIterable<ProviderEvent>;
}
