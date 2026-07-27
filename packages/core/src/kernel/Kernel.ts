/**
 * Kernel — the composable core (impl guide §2, §4). A small agent loop over a
 * brain provider, with everything else (tools, hooks, skills) plugged into
 * registries. Fires hooks at lifecycle points; the approval policy is just one
 * built-in PreToolUse hook.
 *
 * The kernel emits CanonicalEvents on its EventBus; trace logging, UI/task
 * projection, and replay/eval narration can subscribe. Live speech is owned by
 * the Live Host and SpeechScheduler. Tool confirmation is delegated to an
 * injected `confirm` seam (wired by the voice/UI layer to a spoken yes/no).
 */

import {
  type CanonicalEvent,
  type EventType,
  type Phase,
  makeEvent,
  SeqCounter,
  assistantTextDelta,
  assistantTextFinal,
  errorPayload,
  newSessionId,
  permissionRequest,
  reasoning,
  toolCall,
  toolResult,
} from '../core/events.js';
import type { Risk } from '../tools/Tool.js';
import type { VoxConfig } from '../config.js';
import { EventBus } from './EventBus.js';
import { ContextManager } from './contextManager.js';
import { ProviderRegistry } from './registries/ProviderRegistry.js';
import { ToolRegistry } from './registries/ToolRegistry.js';
import { HookRegistry } from './registries/HookRegistry.js';
import { SkillRegistry } from './registries/SkillRegistry.js';
import type { ContentBlock, ToolCall, ToolResult } from './types.js';
import type { Provider, ProviderEvent } from '../providers/Provider.js';
import { builtinTools } from '../tools/index.js';
import { makeControlTools } from '../tools/control.js';
import { ApprovalPolicyHook } from '../hooks/builtin/ApprovalPolicy.js';
import { WorkdirScopeHook } from '../hooks/builtin/WorkdirScope.js';
import { SecretsRedactionHook } from '../hooks/builtin/SecretsRedaction.js';
import { makeUsageHook, type ToolActivity } from '../hooks/builtin/Usage.js';
import { makeUndoHook } from '../hooks/builtin/Undo.js';
import { UndoStack } from '../core/undo.js';
import type { MemoryClient } from '../memory/MemoryClient.js';
import { ContextBuilder } from '../memory/contextBuilder.js';
import { MemoryWriteQueue } from '../memory/MemoryWriteQueue.js';
import { extractEntities } from '../memory/entities.js';
import { MeetingAssistController } from '../memory/meetingAssist.js';
import { oneLine } from '../tools/Tool.js';

export interface ConfirmRequest {
  id: string;
  name: string;
  action: string;
  command: string;
  risk: Risk;
}
export type Confirm = (req: ConfirmRequest) => Promise<boolean>;

export interface KernelOptions {
  providerId?: string;
  sessionId?: string;
  confirm?: Confirm;
  /** Local memory engine client (feature: local-unified-memory-engine).
   * Defaults to a `NullMemoryClient` (always-empty, always-fast) inside
   * `ContextManager` when omitted, so memory is fully optional. */
  memory?: MemoryClient;
  /** Hosted providers supplied by the application composition root. */
  providers?: Provider[];
}

export interface RunTurnOptions {
  signal?: AbortSignal;
  epoch?: number;
  /** Extra metadata copied onto every event from this turn. Worker runners use
   * this to associate kernel events with a background task without changing the
   * canonical event schema. */
  meta?: Record<string, unknown>;
  /** Text-only turn: advertise NO tools to the model so it can only reply in
   * prose — no tool_call, no execution loop, no side effects. Used by the
   * onboarding tutorials (voice muted upstream) so a practice utterance is
   * answered but never acts on the machine. */
  textOnly?: boolean;
  /** Pre-opened speculative stream from openSpeculativeStream(). When
   * provided and the first loop iteration would open a stream, this one is
   * used instead — saving the LLM cold-start latency on adopted turns. */
  speculativeStream?: AsyncIterable<ProviderEvent> | null;
}

export class Kernel {
  readonly bus = new EventBus();
  readonly providers = new ProviderRegistry();
  readonly tools = new ToolRegistry();
  readonly hooks = new HookRegistry();
  readonly skills = new SkillRegistry();
  readonly context: ContextManager;
  readonly activity: ToolActivity = { calls: 0, failures: 0, lastTool: '' };
  readonly undo = new UndoStack();
  readonly sessionId: string;
  private readonly contextBuilder: ContextBuilder;
  readonly memoryQueue: MemoryWriteQueue;
  /** Meeting-assist infrastructure hooks (feature spec T13). Inert until a
   * voice/UI layer calls `.start()` — no rolling buffer, no prefetch, no
   * writes happen unless something explicitly turns it on. */
  readonly meetingAssist: MeetingAssistController;

  private providerId: string;
  private confirm: Confirm;
  private seq = new SeqCounter();
  private turnId = 0;
  private eventEpoch = 0;
  private eventMeta: Record<string, unknown> = {};
  private readonly builtinProviders: Provider[];

  constructor(config: VoxConfig, opts: KernelOptions = {}) {
    this.sessionId = opts.sessionId ?? newSessionId();
    this.providerId = opts.providerId ?? config.brain;
    this.confirm = opts.confirm ?? (async () => true);
    this.builtinProviders = opts.providers ?? [];
    this.context = new ContextManager(config.cwd, config, undefined, {
      memory: opts.memory,
      sessionId: this.sessionId,
    });
    this.contextBuilder = new ContextBuilder(this.context.memory);
    this.memoryQueue = new MemoryWriteQueue(this.context.memory);
    this.meetingAssist = new MeetingAssistController(
      this.context.memory,
      this.context.memoryScope,
      this.memoryQueue,
    );
  }

  /** Register built-in providers, tools, and hooks. User/project sources layer
   * over these (impl guide §1) — wired in later build steps. */
  async loadExtensions(): Promise<void> {
    for (const provider of this.builtinProviders) this.providers.register(provider);

    this.tools.registerAll(builtinTools);
    this.tools.registerAll(makeControlTools(this.context, this.undo, this.skills)); // §6 control tools

    this.hooks.registerAll([
      WorkdirScopeHook, // priority 10 — scope check first
      makeUndoHook(this.undo), // priority 20 — snapshot pre-mutation state
      ApprovalPolicyHook, // priority 100 — voice modes + irreversible floor
      SecretsRedactionHook, // PostToolUse — scrub before trace
      makeUsageHook(this.activity), // PostToolUse — HUD counters
    ]);

    // Skills: discover cheaply (name+description into the prompt); bodies and
    // contributed tools/hooks load on load_skill (§7 progressive disclosure).
    this.skills.attach(this.tools, this.hooks);
    this.skills.discover(this.context.cwd);
    this.context.setSkillCatalog(this.skills.catalog());
    await this.hooks.run('SessionStart', {}, this.context);
  }

  private ev(type: EventType, payload: Record<string, unknown>, phase: Phase): CanonicalEvent {
    return makeEvent({
      type,
      payload,
      sessionId: this.sessionId,
      turnId: this.turnId,
      seq: this.seq.next(),
      brain: this.providerId,
      phase,
      meta: { epoch: this.eventEpoch, ...this.eventMeta },
    });
  }

  private emit(type: EventType, payload: Record<string, unknown>, phase: Phase): void {
    this.bus.emit(this.ev(type, payload, phase));
  }

  /** Drop the conversation and turn counter so the next turn starts fresh (no
   * memory of prior turns). Used when a session is reset (leaving onboarding). */
  reset(): void {
    this.context.reset();
    this.turnId = 0;
  }

  /**
   * Open a speculative LLM stream for `partialText` without processing
   * any events. Returns the raw provider stream so VoxSession can adopt it
   * in the next runTurn (if overlap passes) or cancel it (abort the signal).
   * Returns null when the provider isn't ready — callers treat null as "no
   * speculation available" and fall through to the normal path.
   */
  openSpeculativeStream(
    partialText: string,
    signal: AbortSignal,
  ): AsyncIterable<ProviderEvent> | null {
    try {
      const provider = this.providers.get(this.providerId);
      // Build a temporary message window with the partial as a user turn.
      // We do NOT push this to context — only the real runTurn does that.
      const messages = [...this.context.window(), { role: 'user' as const, content: partialText }];
      return provider.stream({
        model: this.context.model,
        system: this.context.systemPrompt(),
        messages,
        tools: this.tools.specs(),
        threadId: this.sessionId,
        maxTokens: 4096,
        signal,
      });
    } catch {
      // Provider not registered yet or context not ready — degrade silently.
      return null;
    }
  }

  /** One user turn: stream the brain, run tools through the hook gate, loop
   * until the brain stops calling tools (impl guide §4). */
  async runTurn(userText: string, opts: RunTurnOptions = {}): Promise<void> {
    this.turnId += 1;
    this.eventEpoch = opts.epoch ?? this.eventEpoch;
    this.eventMeta = opts.meta ?? {};
    const provider = this.providers.get(this.providerId);
    let pendingToolResults: { calls: ToolCall[]; resultBlocks: ContentBlock[] } | null = null;
    let lastAssistantText = '';

    try {
      await this.hooks.run('UserPromptSubmit', { text: userText }, this.context);
      this.context.push({ role: 'user', content: userText });
      this.emit('turn_start', { utterance: userText }, 'confirmed');

      // Progressive-disclosure memory context (technical PRD "Progressive
      // Disclosure"): a small, capped block of standing context + validated
      // voice prefetch, appended to the system prompt — never awaited past a
      // best-effort resolve, and never a substitute for `memory.search`.
      const memoryBlock = opts.textOnly
        ? ''
        : await this.contextBuilder
            .build(userText, this.context.memoryScope, this.eventEpoch)
            .catch(() => '');
      const systemPrompt = memoryBlock
        ? `${this.context.systemPrompt()}\n\n${memoryBlock}`
        : this.context.systemPrompt();

      for (;;) {
        // First iteration: adopt the speculative stream if one was passed in
        // (VoxSession already opened it at turn_end). Subsequent iterations
        // (tool loops) always open a fresh stream — speculation only applies
        // to the opening exchange.
        const isFirstIteration = pendingToolResults === null;
        const stream =
          isFirstIteration && opts.speculativeStream
            ? opts.speculativeStream
            : provider.stream({
                model: this.context.model,
                system: systemPrompt,
                messages: this.context.window(),
                // textOnly → advertise no tools, so the model can only reply in prose
                // (no tool_call is emitted, the loop below breaks after one text pass).
                tools: opts.textOnly ? [] : this.tools.specs(),
                threadId: this.sessionId,
                maxTokens: 4096,
                signal: opts.signal,
              });

        const calls: ToolCall[] = [];
        const assistantBlocks: ContentBlock[] = [];
        let textBuf = '';

        for await (const e of stream) {
          if (e.kind === 'reasoning') {
            this.emit('reasoning', reasoning(e.text), 'intent');
          } else if (e.kind === 'text') {
            textBuf += e.text;
            this.emit('assistant_text_delta', assistantTextDelta(e.text), 'confirmed');
          } else if (e.kind === 'tool_call') {
            const call: ToolCall = { id: e.id, name: e.name, args: e.args };
            calls.push(call);
            assistantBlocks.push({ type: 'tool_use', id: e.id, name: e.name, input: e.args });
            this.emit('tool_call', toolCall(e.name, e.args, e.id), 'intent');
          } else if (e.kind === 'usage') {
            this.context.addUsage(e);
          }
        }

        if (textBuf.trim()) {
          this.emit('assistant_text_final', assistantTextFinal(textBuf), 'confirmed');
          assistantBlocks.unshift({ type: 'text', text: textBuf });
          lastAssistantText = textBuf;
        }
        // Record the assistant turn (text + any tool_use blocks).
        this.context.push({
          role: 'assistant',
          content: assistantBlocks.length ? assistantBlocks : textBuf,
        });

        if (calls.length === 0) break; // final answer

        // Run each tool through the gate; collect tool_result blocks for the
        // single following user message (Anthropic requires one per tool_use).
        const resultBlocks: ContentBlock[] = [];
        pendingToolResults = { calls, resultBlocks };
        for (const call of this.runnableCalls(calls)) {
          throwIfAborted(opts.signal);
          const result = await this.handleCall(call, opts.signal);
          resultBlocks.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: result.summary || (result.ok ? 'ok' : 'failed'),
            is_error: !result.ok,
          });
          throwIfAborted(opts.signal);
        }
        if (resultBlocks.length) this.context.push({ role: 'user', content: resultBlocks });
        pendingToolResults = null;

        if (this.context.nearLimit()) {
          throwIfAborted(opts.signal);
          await this.hooks.run('PreCompact', {}, this.context);
          const folded = await this.context.compact();
          if (folded > 0) {
            this.emit(
              'reasoning',
              reasoning(`compacting context — folded ${folded} older messages`),
              'intent',
            );
          }
        }
      }

      await this.hooks.run('TurnEnd', {}, this.context);
      this.enqueueTurnMemory(userText, lastAssistantText);
      this.emit('turn_end', {}, 'confirmed');
    } catch (err: any) {
      if (isAbortError(err, opts.signal)) {
        this.pushInterruptedToolResults(pendingToolResults);
        this.emit('turn_end', { interrupted: true }, 'confirmed');
        return;
      }
      this.emit('error', errorPayload(err?.message ?? String(err), false), 'confirmed');
      this.emit('turn_end', {}, 'confirmed');
    } finally {
      this.eventMeta = {};
    }
  }

  private pushInterruptedToolResults(
    pending: { calls: ToolCall[]; resultBlocks: ContentBlock[] } | null,
  ): void {
    if (!pending) return;
    const answered = new Set(
      pending.resultBlocks
        .filter(
          (b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result',
        )
        .map((b) => b.tool_use_id),
    );
    const missing = pending.calls
      .filter((call) => !answered.has(call.id))
      .map((call): ContentBlock => ({
        type: 'tool_result',
        tool_use_id: call.id,
        content: 'interrupted by user',
        is_error: true,
      }));
    const blocks = [...pending.resultBlocks, ...missing];
    if (blocks.length) this.context.push({ role: 'user', content: blocks });
  }

  private runnableCalls(calls: ToolCall[]): ToolCall[] {
    return calls;
  }

  /** Post-turn write enqueue (feature spec "enqueue memory writes after turn
   * completion; do not await"). Fire-and-forget on purpose: this must never
   * delay the turn returning to idle/locked, and a dropped/failed write is
   * only ever a recall miss, never a correctness bug. */
  private enqueueTurnMemory(userText: string, assistantText: string): void {
    if (!userText.trim() && !assistantText.trim()) return;
    const text = [
      `User: ${oneLine(userText, 400)}`,
      assistantText.trim() ? `Exec: ${oneLine(assistantText, 400)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const entities = extractEntities(text);
    this.memoryQueue.enqueue({
      id: `turn-${this.sessionId}-${this.turnId}`,
      priority: 'low',
      epoch: this.eventEpoch,
      node: {
        kind: 'trace',
        text,
        source: { kind: 'agent', id: this.sessionId },
        scope: this.context.memoryScope,
        entities,
        tags: [],
        importance: 0.2,
        refs: [],
        provenance: { turnId: String(this.turnId) },
      },
    });
  }

  /** Gate + execute a single tool call, emitting tool_result. */
  private async handleCall(call: ToolCall, signal?: AbortSignal): Promise<ToolResult> {
    throwIfAborted(signal);
    const risk = this.tools.riskOf(call.name);
    const verdict = await this.hooks.resolvePreToolUse({ call, risk }, this.context);
    throwIfAborted(signal);

    if (verdict.decision === 'deny') {
      const result: ToolResult = { ok: false, denied: true, summary: verdict.reason };
      this.emit('tool_result', toolResult(call.id, false, verdict.reason), 'confirmed');
      return result;
    }

    let effective = call;
    if (verdict.decision === 'modify') effective = { ...call, args: verdict.args };

    if (verdict.decision === 'ask') {
      if (verdict.args) effective = { ...call, args: verdict.args };
      const command = this.commandString(effective);
      this.emit(
        'permission_request',
        permissionRequest(call.id, effective.name, command, 'destructive'),
        'intent',
      );
      // Raced against the signal: a barge-in mid-prompt must abort the turn
      // NOW, not after the human answers (a confirm seam may never resolve).
      const approved = await raceAbort(
        this.confirm({
          id: call.id,
          name: effective.name,
          action: effective.name,
          command,
          risk,
        }),
        signal,
      );
      throwIfAborted(signal);
      if (!approved) {
        const result: ToolResult = { ok: false, skipped: true, summary: 'skipped by user' };
        this.emit('tool_result', toolResult(call.id, false, 'skipped by user'), 'confirmed');
        return result;
      }
    }

    const result = await this.tools.execute(effective, this.context, { signal });
    throwIfAborted(signal);
    await this.hooks.run('PostToolUse', { call: effective, result }, this.context);
    this.emit(
      'tool_result',
      toolResult(call.id, result.ok, result.summary, result.raw),
      'confirmed',
    );
    return result;
  }

  private commandString(call: ToolCall): string {
    if (call.name === 'bash' && typeof call.args.command === 'string') return call.args.command;
    const parts = Object.entries(call.args)
      .map(([k, v]) => `${k}=${String(v).slice(0, 60)}`)
      .join(' ');
    return `${call.name}(${parts})`;
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw abortError();
}

function abortError(): Error {
  const err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Await `p`, but throw AbortError the moment `signal` fires. Exists so a
 * pending tool confirmation cannot keep an aborted turn alive: the turn
 * unwinds immediately and a late answer from the seam is ignored.
 */
function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    // Both handlers still run after an abort settled the outer promise —
    // resolving twice is a no-op, and attaching them keeps a late rejection
    // of `p` from surfacing as an unhandled rejection.
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return Boolean(
    err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError',
  );
}
