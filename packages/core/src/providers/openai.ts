/**
 * OpenAI provider — GPT models as the brain (impl guide §3). Thin client over
 * the `openai` SDK: streams Chat Completions with function-calling tools and
 * normalizes deltas toward the canonical schema (content → text, tool_calls →
 * tool_call, usage → usage).
 *
 * BYO key from env (OPENAI_API_KEY); keychain wiring is shared (secrets.ts).
 * Note: standard GPT chat completions expose no reasoning deltas, so this
 * provider emits no `reasoning` events.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import type { ChatRequest, ModelInfo, Provider, ProviderEvent } from './Provider.js';
import type { ContentBlock, Message } from '../kernel/types.js';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));

export class OpenAIProvider implements Provider {
  readonly id = 'openai';
  private client: any;

  constructor() {
    this.client = this.makeClient();
  }

  private makeClient(): any {
    if (!process.env.OPENAI_API_KEY) return null;
    try {
      const mod = require('openai');
      const OpenAI = mod.default ?? mod;
      return new OpenAI();
    } catch {
      return null;
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const raw = readFileSync(join(HERE, 'models.json'), 'utf-8');
      const catalog = JSON.parse(raw);
      return (catalog.providers?.openai?.models ?? catalog.openai ?? []) as ModelInfo[];
    } catch {
      return [];
    }
  }

  async validateKey(): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.chat.completions.create({
        model: 'gpt-4o-mini',
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
      });
      return true;
    } catch {
      return false;
    }
  }

  async *stream(req: ChatRequest): AsyncIterable<ProviderEvent> {
    if (!this.client) throw new Error('OPENAI_API_KEY not set — cannot reach the brain');

    const messages = [
      { role: 'system', content: req.system },
      ...req.messages.flatMap(toOpenAIMessages),
    ];
    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens ?? 4096,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.input_schema },
      }));
    }

    const stream = await this.client.chat.completions.create(
      body,
      req.signal ? { signal: req.signal } : undefined,
    );

    // Tool calls stream as partial argument fragments keyed by index.
    const acc = new Map<number, { id: string; name: string; args: string }>();

    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];
      const delta = choice?.delta;
      if (delta?.content) yield { kind: 'text', text: delta.content };
      for (const tc of delta?.tool_calls ?? []) {
        const cur = acc.get(tc.index) ?? { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name = tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        acc.set(tc.index, cur);
      }
      if (chunk.usage) {
        yield {
          kind: 'usage',
          inputTokens: chunk.usage.prompt_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens ?? 0,
          cacheReadTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          cacheWriteTokens: 0,
        };
      }
    }

    for (const c of acc.values()) {
      let args: Record<string, unknown>;
      try {
        args = c.args ? JSON.parse(c.args) : {};
      } catch {
        args = {}; // malformed tool JSON → empty args, never a crash
      }
      yield { kind: 'tool_call', id: c.id, name: c.name, args };
    }
  }
}

/** Map one provider-agnostic Message to one or more OpenAI messages. */
function toOpenAIMessages(m: Message): any[] {
  if (typeof m.content === 'string') return [{ role: m.role, content: m.content }];

  if (m.role === 'assistant') {
    const text = m.content
      .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('');
    const toolCalls = m.content
      .filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use')
      .map((b) => ({
        id: b.id,
        type: 'function',
        function: { name: b.name, arguments: JSON.stringify(b.input) },
      }));
    const msg: Record<string, unknown> = { role: 'assistant', content: text || null };
    if (toolCalls.length) msg.tool_calls = toolCalls;
    return [msg];
  }

  // user message carrying tool_result blocks → one OpenAI tool message each.
  return m.content
    .filter((b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result')
    .map((b) => ({ role: 'tool', tool_call_id: b.tool_use_id, content: b.content }));
}
