/**
 * Runs the functions the delegate model calls, and gives it the answers.
 *
 * Why: a delegate run may call several functions, and may still be writing one (a lesson) while
 * the earlier ones are already known. The rules that keep this honest live here: every call is
 * answered exactly once, even when it fails or never returns; all answers of a run are sent
 * together, followed by one "continue"; a lesson's steps are handed on as each is written; and
 * hanging up stops everything and says nothing more.
 * How it fits: `LiveSession` events -> `ToolCalls` -> a `ToolRunner` (the host or the desktop) and
 * back through `ToolVoice`. Both neighbours are interfaces, so tests need neither.
 *
 * Plain English: the model asks, something does it, and the model gets told how it went.
 */

import { ArrayItemStream } from './ArrayItemStream.js';
import type { LiveEvent } from './protocol.js';
import {
  ArgBudget,
  MAX_BATCH_ANSWERS,
  MAX_CALL_ARG_BYTES,
  MAX_BATCH_CALLS,
  MAX_PENDING_BATCHES,
  MAX_LESSON_STEPS,
  MAX_OPEN_STREAMS,
} from './toolBounds.js';
import { boundedOutput } from './toolOutput.js';
import { failureOutput, isRecord, parseArguments, titleOf } from './toolArguments.js';
import { EXPLAIN } from './tools.js';

export interface ToolInvocation {
  callId: string;
  name: string;
  /** Parsed arguments. For `explain` the steps were already handed on, so they are left out. */
  args: Record<string, unknown>;
}

export interface ToolRunner {
  /** Do the work; unexpected rejections become a safe failed answer and stop its lesson. */
  run(call: ToolInvocation, signal: AbortSignal): Promise<unknown>;
  /** One lesson step is complete while the lesson is still being written. */
  lessonStep(callId: string, index: number, title: string | null, step: unknown): void;
  /** A lesson that already handed on steps will not finish (bad arguments, too big, timed out, hung up). Called at most once per lesson. */
  lessonAborted?(callId: string): void;
}

/** The part of `LiveSession` a run needs. */
export interface ToolVoice {
  sendToolOutput(callId: string, output: string): void;
  continueDelegate(): void;
}

/** A tool that has not answered by now is reported failed, so the delegate never waits forever. */
export const TOOL_TIMEOUT_MS = 15_000;
/** Places for calls announced while the streaming ones are full; they only remember to fail. */
const MAX_OPEN_ENTRIES = MAX_OPEN_STREAMS * 4;

interface Open {
  callId: string;
  name: string;
  stream: ArrayItemStream | null;
  streamed: number;
  args: string;
  bytes: number;
  /** Why this call can no longer run; it is answered with a failure when it completes. */
  failed: string | null;
}

interface Batch {
  calls: number;
  work: Set<Promise<void>>;
  answers: Array<{ callId: string; name: string; output: string; ok: boolean }>;
  ended: boolean;
}

export class ToolCalls {
  private readonly open = new Map<string, Open>();
  private readonly batches = new Map<string, Batch>();
  private readonly controller = new AbortController();
  private readonly budget = new ArgBudget();
  /** Lessons that have handed on a step and are not yet finished. Bounded by the open calls. */
  private readonly lessons = new Set<string>();

  constructor(
    private readonly voice: ToolVoice,
    private readonly runner: ToolRunner,
    private readonly timeoutMs: number = TOOL_TIMEOUT_MS,
  ) {}

  /** Feed every event from the session; events that are not about functions are ignored. */
  handle(event: LiveEvent): void {
    if (this.controller.signal.aborted) return;
    switch (event.type) {
      case 'tool_started':
        this.onStarted(event.itemId, event.callId, event.name);
        return;
      case 'tool_args':
        this.onArgs(event.itemId, event.delta);
        return;
      case 'tool_call':
        this.onCall(event.delegationId, event.itemId, event.callId, event.name, event.arguments);
        return;
      case 'delegate_ended':
        this.onEnded(event.delegationId);
        return;
      default:
        return;
    }
  }

  /** The call is over: stop every function and send nothing more. */
  cancelAll(): void {
    this.controller.abort();
    for (const callId of [...this.lessons]) this.abortLesson(callId);
    for (const open of this.open.values()) this.discard(open, null);
    this.open.clear();
    this.batches.clear();
  }

  /** Resolves when nothing is running. Used in tests. */
  async whenIdle(): Promise<void> {
    for (const batch of [...this.batches.values()]) await Promise.allSettled([...batch.work]);
  }

  private onStarted(itemId: string, callId: string, name: string): void {
    if (this.open.has(itemId)) return;
    const streaming = [...this.open.values()].filter((open) => open.failed === null).length;
    if (streaming >= MAX_OPEN_STREAMS) {
      if (this.open.size < MAX_OPEN_ENTRIES) {
        this.open.set(itemId, { callId, name, stream: null, streamed: 0, args: '', bytes: 0, failed: 'Too many calls at once.' });
      }
      return;
    }
    const stream = name === EXPLAIN ? new ArrayItemStream('steps') : null;
    this.open.set(itemId, { callId, name, stream, streamed: 0, args: '', bytes: 0, failed: null });
  }

  private onArgs(itemId: string, delta: string): void {
    const open = this.open.get(itemId);
    if (!open || open.failed !== null) return;
    const size = Buffer.byteLength(delta);
    if (!this.budget.reserve(open.bytes, size)) {
      this.discard(open, 'The arguments were too large.');
      return;
    }
    open.bytes += size;
    open.args += delta;
    if (open.stream === null) return;
    for (const step of open.stream.push(delta)) {
      if (open.streamed >= MAX_LESSON_STEPS) {
        this.discard(open, 'The lesson had too many steps.');
        return;
      }
      this.lessons.add(open.callId);
      this.runner.lessonStep(open.callId, open.streamed, titleOf(open.args), step);
      open.streamed += 1;
    }
  }

  /** Free what a call holds. With a reason it also can never run: a started lesson is told to stop. */
  private discard(open: Open, reason: string | null): void {
    this.budget.release(open.bytes);
    open.bytes = 0;
    open.args = '';
    open.stream = null;
    if (reason === null) return;
    open.failed = reason;
    this.abortLesson(open.callId);
  }

  private abortLesson(callId: string): void {
    if (!this.lessons.delete(callId)) return;
    try {
      this.runner.lessonAborted?.(callId);
    } catch {
      // Best effort: the call must still be answered.
    }
  }

  private onCall(delegationId: string, itemId: string, callId: string, name: string, raw: string): void {
    const open = this.open.get(itemId);
    this.open.delete(itemId);
    if (open && (open.callId !== callId || open.name !== name)) {
      this.discard(open, 'The call identity did not match.');
    }
    if (open) this.budget.release(open.bytes);
    const batch = this.batchFor(delegationId);
    if (!batch) {
      // No global slot means no retained work: refuse immediately without allocating a batch.
      this.abortLesson(callId);
      this.voice.sendToolOutput(callId, failureOutput('Too many calls at once.'));
      this.voice.continueDelegate();
      return;
    }
    if (batch.calls >= MAX_BATCH_CALLS) {
      this.abortLesson(callId);
      if (batch.answers.length < MAX_BATCH_ANSWERS) batch.answers.push({ callId, name, output: failureOutput('Too many calls at once.'), ok: false });
      return;
    }
    batch.calls += 1;
    const tooLarge = Buffer.byteLength(raw) > MAX_CALL_ARG_BYTES;
    const args = open?.failed || tooLarge ? null : parseArguments(raw);
    let invocation: ToolInvocation | null = null;
    let failure: string | null = open?.failed ?? null;
    if (args === null) {
      failure ??= tooLarge ? 'The arguments were too large.' : 'The arguments were not valid JSON.';
      this.abortLesson(callId);
    } else if (name === EXPLAIN) {
      // The stream only ever hands on objects, so only objects are counted here: an array position
      // would otherwise point at the wrong step.
      const steps = Array.isArray(args.steps) ? args.steps.filter(isRecord) : [];
      if (steps.length > MAX_LESSON_STEPS) {
        failure = 'The lesson had too many steps.';
        this.abortLesson(callId);
      }
      // Anything the stream did not already hand on (a missed delta, or no deltas at all).
      for (let index = open?.streamed ?? 0; failure === null && index < steps.length; index += 1) {
        this.lessons.add(callId);
        this.runner.lessonStep(callId, index, titleOf(raw), steps[index]);
      }
      const { steps: _steps, ...rest } = args;
      if (failure === null) invocation = { callId, name, args: { ...rest, stepCount: steps.length } };
    } else {
      invocation = { callId, name, args };
    }
    const work = this.execute(invocation, failure).then(({ output, ok }) => {
      if (ok) this.lessons.delete(callId);
      else this.abortLesson(callId);
      if (batch.answers.length < MAX_BATCH_ANSWERS) batch.answers.push({ callId, name, output, ok });
    });
    batch.work.add(work);
    void work.finally(() => {
      batch.work.delete(work);
      this.flush(delegationId, batch);
    });
  }

  private onEnded(delegationId: string): void {
    const batch = this.batches.get(delegationId);
    if (!batch) return;
    batch.ended = true;
    this.flush(delegationId, batch);
  }

  private batchFor(delegationId: string): Batch | null {
    let batch = this.batches.get(delegationId);
    if (!batch) {
      if (this.batches.size >= MAX_PENDING_BATCHES) return null;
      batch = { calls: 0, work: new Set(), answers: [], ended: false };
      this.batches.set(delegationId, batch);
    }
    return batch;
  }

  /** Every answered tool batch must resume its backend, even when speech is already active. */
  private flush(delegationId: string, batch: Batch): void {
    if (!batch.ended || batch.work.size > 0 || this.controller.signal.aborted) return;
    this.batches.delete(delegationId);
    if (batch.answers.length === 0) return;
    for (const { callId, output } of batch.answers) this.voice.sendToolOutput(callId, output);
    this.voice.continueDelegate();
  }

  private async execute(call: ToolInvocation | null, failure: string | null): Promise<{ output: string; ok: boolean }> {
    if (call === null) return { output: failureOutput(failure ?? 'That did not work.'), ok: false };
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(this.timeoutMs)]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<'expired'>((resolve) => {
      timer = setTimeout(() => resolve('expired'), this.timeoutMs);
    });
    try {
      const result = await Promise.race([this.runner.run(call, signal), expired]);
      if (result === 'expired') {
        this.abortLesson(call.callId);
        return { output: failureOutput('That took too long.'), ok: false };
      }
      const payload = result ?? { ok: true };
      const ok = !isRecord(payload) || payload.ok !== false;
      return { output: boundedOutput(payload, ok), ok };
    } catch {
      // The reason stays in the host's own logs: the model must not read a raw error aloud.
      return { output: failureOutput('That did not work.'), ok: false };
    } finally {
      clearTimeout(timer);
    }
  }
}
