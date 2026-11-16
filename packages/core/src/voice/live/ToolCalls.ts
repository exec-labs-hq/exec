/** Runs bounded tool batches, and retires cancelled calls without answering them. */

import type { LiveEvent } from './protocol.js';
import {
  ArgBudget,
  MAX_BATCH_ANSWERS,
  MAX_CALL_ARG_BYTES,
  MAX_BATCH_CALLS,
  MAX_PENDING_BATCHES,
  MAX_OPEN_STREAMS,
} from './toolBounds.js';
import { ToolExecution } from './ToolExecution.js';
import { reservesDelegateVoice } from './taskAdmission.js';
import { failureOutput, parseArguments } from './toolArguments.js';

export interface ToolInvocation {
  callId: string;
  name: string;
  /** Parsed arguments. */
  args: Record<string, unknown>;
}

export interface ToolRunner {
  /** Do the work; unexpected rejections become a safe failed answer. */
  run(call: ToolInvocation, signal: AbortSignal): Promise<unknown>;
}

/** The part of `LiveSession` a run needs. */
export interface ToolVoice {
  sendToolOutput(callId: string, output: string): void;
  continueDelegate(reserveVoice?: boolean): number | void;
  abandonDelegateVoice?(token: number): void;
}

/** A tool that has not answered by now is reported failed, so the delegate never waits forever. */
export const TOOL_TIMEOUT_MS = 15_000;
/** Places for calls announced while the streaming ones are full; they only remember to fail. */
const MAX_OPEN_ENTRIES = MAX_OPEN_STREAMS * 4;
const CANCELLED = 'The call was cancelled.';

interface Open {
  callId: string;
  name: string;
  bytes: number;
  /** Why this call can no longer run; it is answered with a failure when it completes. */
  failed: string | null;
}

interface Batch {
  calls: number;
  work: Set<Promise<void>>;
  answers: Array<{ callId: string; name: string; output: string; ok: boolean; reserveVoice: boolean }>;
  ended: boolean;
}

export class ToolCalls {
  private readonly open = new Map<string, Open>();
  private readonly batches = new Map<string, Batch>();
  private readonly executions = new Map<string, ToolExecution>();
  private readonly reserved = new Map<number, Set<string>>();
  private readonly controller = new AbortController();
  private readonly budget = new ArgBudget();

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
      case 'tool_cancelled':
        this.cancel(event.callIds);
        return;
      default:
        return;
    }
  }

  /** The call is over: stop every function and send nothing more. */
  cancelAll(): void {
    this.controller.abort();
    this.executions.clear();
    for (const open of this.open.values()) this.discard(open, null);
    this.open.clear();
    this.batches.clear();
    this.reserved.clear();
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
        this.open.set(itemId, { callId, name, bytes: 0, failed: 'Too many calls at once.' });
      }
      return;
    }
    this.open.set(itemId, { callId, name, bytes: 0, failed: null });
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
  }

  /** Free what a call holds. With a reason it also can never run. */
  private discard(open: Open, reason: string | null): void {
    this.budget.release(open.bytes);
    open.bytes = 0;
    if (reason !== null) open.failed = reason;
  }

  private cancel(callIds: string[]): void {
    const cancelled = new Set(callIds);
    for (const open of this.open.values()) {
      if (cancelled.has(open.callId)) this.discard(open, CANCELLED);
    }
    for (const callId of cancelled) this.executions.get(callId)?.cancel();
    for (const batch of this.batches.values()) {
      batch.answers = batch.answers.filter(answer => !cancelled.has(answer.callId));
    }
    for (const [token, owners] of this.reserved) {
      for (const callId of cancelled) owners.delete(callId);
      if (owners.size === 0) {
        this.reserved.delete(token);
        this.voice.abandonDelegateVoice?.(token);
      }
    }
  }

  private onCall(delegationId: string, itemId: string, callId: string, name: string, raw: string): void {
    const open = this.open.get(itemId);
    this.open.delete(itemId);
    if (open?.failed === CANCELLED) return;
    if (open && (open.callId !== callId || open.name !== name)) {
      this.discard(open, 'The call identity did not match.');
    }
    if (open) this.budget.release(open.bytes);
    if (this.executions.has(callId)) return;
    const batch = this.batchFor(delegationId);
    if (!batch) {
      // No global slot means no retained work: refuse immediately without allocating a batch.
      this.voice.sendToolOutput(callId, failureOutput('Too many calls at once.'));
      this.rememberReserved(this.voice.continueDelegate(), new Set([callId]));
      return;
    }
    if (batch.calls >= MAX_BATCH_CALLS) {
      if (batch.answers.length < MAX_BATCH_ANSWERS) batch.answers.push({ callId, name, output: failureOutput('Too many calls at once.'), ok: false, reserveVoice: true });
      return;
    }
    batch.calls += 1;
    const tooLarge = Buffer.byteLength(raw) > MAX_CALL_ARG_BYTES;
    const args = open?.failed || tooLarge ? null : parseArguments(raw);
    let failure: string | null = open?.failed ?? null;
    if (args === null) failure ??= tooLarge ? 'The arguments were too large.' : 'The arguments were not valid JSON.';
    const invocation: ToolInvocation | null = args === null ? null : { callId, name, args };
    const execution = new ToolExecution();
    this.executions.set(callId, execution);
    const work = execution.run(this.runner.run.bind(this.runner), invocation, failure, this.controller.signal, this.timeoutMs).then(result => {
      if (result === null) return;
      const { output, ok } = result;
      if (batch.answers.length < MAX_BATCH_ANSWERS) batch.answers.push({ callId, name, output, ok, reserveVoice: reservesDelegateVoice(result) });
    });
    batch.work.add(work);
    void work.finally(() => {
      this.executions.delete(callId);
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
    const owners = new Set(batch.answers.filter((answer) => answer.reserveVoice).map((answer) => answer.callId));
    this.rememberReserved(this.voice.continueDelegate(owners.size > 0), owners);
  }

  private rememberReserved(token: number | void, owners: Set<string>): void {
    if (typeof token !== 'number' || owners.size === 0) return;
    if (this.reserved.size >= MAX_PENDING_BATCHES) {
      const oldest = this.reserved.keys().next().value;
      if (oldest !== undefined) this.reserved.delete(oldest);
    }
    this.reserved.set(token, owners);
  }

}
