/**
 * Anthropic provider — the brain (impl guide §3). Thin client over
 * @anthropic-ai/sdk: streams a turn and normalizes SSE blocks toward the
 * canonical schema (tool_use → tool_call, thinking → reasoning, usage → usage).
 *
 * BYO key from env (ANTHROPIC_API_KEY) for now; the keychain-backed secrets
 * store is onboarding (build order step 6), out of scope for the core.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import type { ChatRequest, ModelInfo, Provider, ProviderEvent } from './Provider.js';
import type { ContentBlock, Message } from '../kernel/types.js';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));

export class AnthropicProvider implements Provider {
  readonly id = 'anthropic';
  private client: any;

  constructor() {
    this.client = this.makeClient();
  }

  private makeClient(): any {
    if (!process.env.ANTHROPIC_API_KEY) return null;
    try {
      const mod = require('@anthropic-ai/sdk');
      const Anthropic = mod.default ?? mod;
      return new Anthropic();
    } catch {
      return null;
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const raw = readFileSync(join(HERE, 'models.json'), 'utf-8');
      const catalog = JSON.parse(raw);
      return (catalog.providers?.anthropic?.models ?? catalog.anthropic ?? []) as ModelInfo[];
    } catch {
      return [];
    }
  }

  async validateKey(): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
      });
      return true;
    } catch {
      return false;
    }
  }

  async *stream(req: ChatRequest): AsyncIterable<ProviderEvent> {
    if (!this.client) {
      throw new Error('ANTHROPIC_API_KEY not set — cannot reach the brain');
    }

    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens ?? 4096,
      system: req.system,
      messages: req.messages.map(toAnthropicMessage),
      stream: true,
    };
    if (req.tools.length) body.tools = req.tools;
    if (req.thinking) {
      const budget = req.thinkingBudget ?? 2048;
      body.thinking = { type: 'enabled', budget_tokens: budget };
      // max_tokens must exceed the thinking budget.
      body.max_tokens = Math.max((req.maxTokens ?? 4096) + budget, budget + 1024);
    }

    const stream = await this.client.messages.create(
      body,
      req.signal ? { signal: req.signal } : undefined,
    );

    // Per-index accumulators for streamed content blocks.
    const blocks = new Map<number, { type: string; name?: string; id?: string; json: string }>();

    for await (const event of stream) {
      switch (event.type) {
        case 'content_block_start': {
          const b = event.content_block;
          blocks.set(event.index, {
            type: b.type,
            name: b.name,
            id: b.id,
            json: '',
          });
          break;
        }
        case 'content_block_delta': {
          const d = event.delta;
          if (d.type === 'text_delta' && d.text) {
            yield { kind: 'text', text: d.text };
          } else if (d.type === 'thinking_delta' && d.thinking) {
            yield { kind: 'reasoning', text: d.thinking };
          } else if (d.type === 'input_json_delta') {
            const acc = blocks.get(event.index);
            if (acc) acc.json += d.partial_json ?? '';
          }
          break;
        }
        case 'content_block_stop': {
          const acc = blocks.get(event.index);
          if (acc?.type === 'tool_use') {
            let args: Record<string, unknown>;
            try {
              args = acc.json ? JSON.parse(acc.json) : {};
            } catch {
              args = {}; // malformed tool JSON → empty args, never a crash
            }
            yield { kind: 'tool_call', id: acc.id ?? '', name: acc.name ?? '', args };
          }
          blocks.delete(event.index);
          break;
        }
        case 'message_start': {
          const u = event.message?.usage;
          if (u) yield usageEvent(u);
          break;
        }
        case 'message_delta': {
          const u = event.usage;
          if (u) yield usageEvent(u);
          break;
        }
      }
    }
  }
}

function usageEvent(u: any): ProviderEvent {
  return {
    kind: 'usage',
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  };
}

/** Map a provider-agnostic Message to the Anthropic MessageParam shape. */
function toAnthropicMessage(m: Message): { role: 'user' | 'assistant'; content: unknown } {
  if (typeof m.content === 'string') return { role: m.role, content: m.content };
  return { role: m.role, content: m.content.map(toAnthropicBlock) };
}

function toAnthropicBlock(b: ContentBlock): unknown {
  switch (b.type) {
    case 'text':
      return { type: 'text', text: b.text };
    case 'tool_use':
      return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
    case 'tool_result':
      return {
        type: 'tool_result',
        tool_use_id: b.tool_use_id,
        content: b.content,
        is_error: b.is_error ?? false,
      };
  }
}
