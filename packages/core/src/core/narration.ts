/**
 * Narration layer — the research core (PRD §6.3; TS UI guide §5.6).
 *
 * Transforms canonical events → spoken-thought text, in real time, faithfully.
 * Groups the event stream into *logical steps* and emits one short spoken line
 * per step as events arrive, so narration overlaps the agent's work and kills
 * dead air.
 *
 * Two engines share the same lifecycle:
 * - TemplateNarrator — deterministic, rule-based (a benchmark baseline, §10.3;
 *   also the offline/no-API fallback).
 * - LLM narrators    — Haiku/gpt-4o-mini prompt-based narration (the v0 product).
 *
 * Both run the faithfulness checker on every emitted line.
 */

import type { CanonicalEvent } from './events.js';
import type { Verbosity, NarrationProvider } from '../config.js';
import type { NarrationTurn } from './traceLogger.js';
import { FaithfulnessChecker } from './faithfulness.js';
import { SYSTEM, buildUserPrompt } from './prompts.js';
import { AsyncQueue } from './asyncQueue.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const FLUSH = Symbol('flush');
const END = Symbol('end'); // sentinel on the output queue

type InItem = CanonicalEvent | typeof FLUSH;

/** A logical step: a reasoning burst + the tool call/result it leads to, or a
 * standalone assistant answer. */
class Step {
  events: CanonicalEvent[] = [];
  add(ev: CanonicalEvent): void {
    this.events.push(ev);
  }
  get empty(): boolean {
    return this.events.length === 0;
  }
  get refs(): number[] {
    return this.events.map((e) => e.seq);
  }
  render(): string {
    const lines: string[] = [];
    for (const e of this.events) {
      const p = e.payload as Record<string, any>;
      switch (e.type) {
        case 'reasoning':
          lines.push(`[reasoning] ${String(p.text ?? '').trim()}`);
          break;
        case 'tool_call':
          lines.push(`[intends] ${p.name}(${argsStr(p.args ?? {})})`);
          break;
        case 'tool_result': {
          const ok = p.ok ? 'ok' : 'FAILED';
          lines.push(`[confirmed ${ok}] ${String(p.summary ?? '')}`.replace(/\s+$/, ''));
          break;
        }
        case 'assistant_text':
          lines.push(`[answer] ${String(p.text ?? '').trim()}`);
          break;
        case 'error':
          lines.push(`[error] ${String(p.message ?? '')}`);
          break;
      }
    }
    return lines.join('\n');
  }
}

function argsStr(args: Record<string, unknown>): string {
  return Object.keys(args)
    .slice(0, 3)
    .map((k) => `${k}=${String(args[k]).slice(0, 40)}`)
    .join(', ');
}

/** Shared lifecycle: input queue → step grouping → narrate → output queue. */
export abstract class NarrationEngine {
  /**
   * Optional stale-step gate, consulted BEFORE `narrate()`. A barge-in bumps
   * the session epoch; without this check every already-grouped step of the
   * dead turn would still burn an LLM (Haiku) call just to be discarded.
   * `undefined` epoch means the step's events carried none (template/replay
   * paths) — the predicate decides how to treat that.
   */
  shouldEmit?: (epoch: number | undefined) => boolean;
  readonly verbosity: Verbosity;
  readonly checker = new FaithfulnessChecker();
  private inQ = new AsyncQueue<InItem>();
  private outQ = new AsyncQueue<NarrationTurn | typeof END>();
  private worker: Promise<void> | null = null;
  private prior: string[] = [];
  private window: CanonicalEvent[] = [];

  constructor(verbosity: Verbosity = 'standard') {
    this.verbosity = verbosity;
  }

  start(): void {
    if (this.worker === null) this.worker = this.run();
  }

  push(ev: CanonicalEvent): void {
    this.inQ.put(ev);
  }

  /** Signal end of turn; drains the pending step and closes the stream. */
  flush(): void {
    this.inQ.put(FLUSH);
  }

  private async run(): Promise<void> {
    let step = new Step();
    while (true) {
      const item = await this.inQ.get();
      if (item === FLUSH) {
        await this.emit(step);
        this.outQ.put(END);
        return;
      }
      const ev = item;
      this.window.push(ev);
      // turn_start/turn_end carry no spoken content.
      if (ev.type === 'turn_start' || ev.type === 'turn_end') {
        await this.emit(step);
        step = new Step();
        continue;
      }
      // Live assistant answer speech is handled by the realtime sentence buffer.
      // The narrator should not summarize or re-speak answer deltas/finals.
      if (ev.type === 'assistant_text_delta') continue;
      if (ev.type === 'assistant_text_final') {
        step = new Step();
        continue;
      }
      step.add(ev);
      // Flush a step at a faithful boundary: a confirmed result, a final
      // answer, or an error — the points where there's something true to say.
      if (ev.type === 'tool_result' && ev.phase === 'confirmed') {
        await this.emit(step);
        step = new Step();
      } else if (ev.type === 'assistant_text' || ev.type === 'error') {
        await this.emit(step);
        step = new Step();
      }
    }
  }

  private async emit(step: Step): Promise<void> {
    if (step.empty) return;
    // Epoch is resolved first so the stale gate can drop the step BEFORE the
    // narrate() call — no API spend on steps from an aborted turn.
    const epoch = step.events
      .map((ev) => ev.meta.epoch)
      .findLast((value): value is number => typeof value === 'number');
    if (this.shouldEmit && !this.shouldEmit(epoch)) return;
    let text = await this.narrate(step.render(), this.prior);
    if (!text) return;
    text = text.trim();
    if (!text) return;
    const div = this.checker.check(text, this.window);
    this.prior.push(text);
    this.outQ.put({ text, refs: step.refs, verbosity: this.verbosity, divergence: div, epoch });
  }

  async *spokenTurns(): AsyncIterator<NarrationTurn> {
    while (true) {
      const nt = await this.outQ.get();
      if (nt === END) return;
      yield nt;
    }
  }

  abstract narrate(stepText: string, prior: string[]): Promise<string | null>;
}

/** Deterministic, no-API narration. Faithful by construction: it only speaks
 * completion for confirmed results. */
export class TemplateNarrator extends NarrationEngine {
  async narrate(stepText: string, _prior: string[] = []): Promise<string | null> {
    const lines = stepText.split('\n');
    const done = lines
      .filter((l) => l.startsWith('[confirmed ok]'))
      .map((l) => l.slice('[confirmed ok] '.length));
    const failed = lines.filter((l) => l.startsWith('[confirmed FAILED]'));
    const intent = lines
      .filter((l) => l.startsWith('[intends]'))
      .map((l) => l.slice('[intends] '.length));
    const answer = lines
      .filter((l) => l.startsWith('[answer]'))
      .map((l) => l.slice('[answer] '.length));
    if (answer.length) return answer[0];
    if (failed.length) return 'that failed — looking at the error';
    if (done.length) return done[0] ? `done: ${done[0]}` : 'done';
    if (intent.length) return `about to run ${intent[0].split('(')[0]}`;
    return null;
  }
}

/** Prompt-based narration over an API. Provider subclasses supply a `complete`
 * call. Falls back to the template narrator if the SDK / key is unavailable,
 * so the loop never stalls. */
abstract class LLMNarrator extends NarrationEngine {
  protected model: string;
  protected maxTokens: number;
  protected fallback: TemplateNarrator;
  protected client: unknown;

  constructor(verbosity: Verbosity, model: string, maxTokens = 60) {
    super(verbosity);
    this.model = model;
    this.maxTokens = maxTokens;
    this.fallback = new TemplateNarrator(verbosity);
    this.client = this.makeClient();
  }

  protected abstract makeClient(): unknown;
  protected abstract complete(system: string, user: string): Promise<string | null>;

  async narrate(stepText: string, prior: string[]): Promise<string | null> {
    if (this.client === null) return this.fallback.narrate(stepText, prior);
    try {
      const out = await this.complete(SYSTEM, buildUserPrompt(stepText, prior, this.verbosity));
      return (out ?? '').trim() || null;
    } catch {
      return this.fallback.narrate(stepText, prior);
    }
  }
}

export class AnthropicNarrator extends LLMNarrator {
  constructor(verbosity: Verbosity = 'standard', model = 'claude-haiku-4-5-20251001') {
    super(verbosity, model);
  }
  protected makeClient(): unknown {
    if (!process.env.ANTHROPIC_API_KEY) return null;
    try {
      // Lazy require so the SDK stays optional.
      const mod = require('@anthropic-ai/sdk');
      const Anthropic = mod.default ?? mod;
      return new Anthropic();
    } catch {
      return null;
    }
  }
  protected async complete(system: string, user: string): Promise<string | null> {
    const client = this.client as any;
    const resp = await client.messages.create({
      model: this.model,
      max_tokens: this.maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
    });
    return (resp.content as any[])
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
}

export class OpenAINarrator extends LLMNarrator {
  constructor(verbosity: Verbosity = 'standard', model = 'gpt-4o-mini') {
    super(verbosity, model);
  }
  protected makeClient(): unknown {
    if (!process.env.OPENAI_API_KEY) return null;
    try {
      const mod = require('openai');
      const OpenAI = mod.default ?? mod;
      return new OpenAI();
    } catch {
      return null;
    }
  }
  protected async complete(system: string, user: string): Promise<string | null> {
    const client = this.client as any;
    const resp = await client.chat.completions.create({
      model: this.model,
      max_tokens: this.maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    });
    return resp.choices[0].message.content;
  }
}

const DEFAULT_MODEL: Record<NarrationProvider, string> = {
  anthropic: 'claude-haiku-4-5-20251001',
  openai: 'gpt-4o-mini',
};

/** Factory: build a narrator by provider (anthropic | openai | template). */
export function makeNarrator(
  provider: NarrationProvider | 'template' = 'anthropic',
  verbosity: Verbosity = 'standard',
  model: string | null = null,
): NarrationEngine {
  if (provider === 'template') return new TemplateNarrator(verbosity);
  const mdl = model ?? DEFAULT_MODEL[provider] ?? DEFAULT_MODEL.anthropic;
  if (provider === 'openai') return new OpenAINarrator(verbosity, mdl);
  return new AnthropicNarrator(verbosity, mdl);
}
