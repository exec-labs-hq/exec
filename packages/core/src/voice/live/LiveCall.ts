/**
 * The rules for turning "the person asked for something" into work and back into speech.
 *
 * Why: the voice model never touches anything. Each delegation goes to a backend (a coding agent,
 * the personal coordinator), and only what that backend reports is sent back to be spoken. This
 * class owns the rules in between, so every backend behaves the same on the call: one failure
 * never goes silent, one slow task never blocks another, and nothing is said after hanging up.
 * How it fits: `LiveSession` delegation -> `LiveCall.handle` -> `DelegationBackend` events ->
 * `LiveSession.append`. Both neighbours are interfaces, so tests need neither.
 *
 * Plain English: the person asks, a worker does it, and this decides what gets said when.
 */

import type { Delegation } from './LiveSession.js';
import type { AppendKind } from './protocol.js';
import { MAX_BATCH_CALLS } from './toolBounds.js';
/** What a backend reports while it works. Words in `say` are spoken, so they must be fit to be heard. */
export type BackendEvent =
  | { type: 'progress'; text: string }
  | { type: 'say'; text: string }
  /** What the worker is doing now, in a sentence. Said in the voice's own words, and dropped if the voice is busy. */
  | { type: 'status'; text: string }
  | { type: 'done'; text?: string }
  | { type: 'failed'; message: string };

export interface BackendTask {
  id: string;
  /** What the person asked, in their words. */
  request: string;
  /** The recent exchange, oldest first. */
  context: readonly string[];
}

export interface DelegationBackend {
  /** Do the work, reporting as it goes. Must stop promptly when `signal` aborts. */
  run(task: BackendTask, signal: AbortSignal): AsyncIterable<BackendEvent>;
}

/** The part of `LiveSession` a call needs: speaking and quietly informing. */
export interface Voice {
  append(kind: AppendKind, delegationId: string | null, content: string): void;
}

/** Tasks running at once. A person cannot follow more by ear, and each one costs an agent turn. */
/** What `handle` did with a delegation. Only `busy` and `empty` mean nothing was started. */
export type Admission = 'started' | 'duplicate' | 'empty' | 'busy';

export const MAX_ACTIVE_TASKS = 4;
/** Distinct normalized requests remembered in one user utterance (matches MAX_BATCH_CALLS = 32). */
const MAX_SEEN_REQUESTS = MAX_BATCH_CALLS;

const DIDNT_CATCH = "I didn't catch that. Could you say it again?";
const TOO_BUSY = "I'm already working on a few things. Let me finish one of them first.";
const COULDNT_FINISH = "I couldn't finish that. Nothing was changed that I know of.";

const normalizeRequest = (request: string): string => request.trim().replace(/\s+/g, ' ').toLowerCase();

export class LiveCall {
  private readonly active = new Map<string, { controller: AbortController; key: string }>();
  private readonly running = new Set<Promise<void>>();
  private lastSpeechEpoch = -1;
  private readonly seenInTurn = new Set<string>();
  constructor(
    private readonly voice: Voice,
    private readonly backend: DelegationBackend,
    private readonly maxActive: number = MAX_ACTIVE_TASKS,
    /** Told the running-task count each time a task starts or ends. */
    private readonly onActive: (count: number) => void = () => undefined,
  ) {}

  get activeCount(): number {
    return this.active.size;
  }

  /** Admit once per distinct spoken request; refused work never becomes a successful duplicate. */
  handleToolRequest(delegation: Delegation, speechEpoch: number): Admission {
    const key = normalizeRequest(delegation.request);
    if (key === '') return 'empty';
    if (speechEpoch !== this.lastSpeechEpoch) {
      this.lastSpeechEpoch = speechEpoch;
      this.seenInTurn.clear();
    }
    for (const entry of this.active.values()) {
      if (entry.key === key) return 'duplicate';
    }
    if (this.seenInTurn.has(key)) return 'duplicate';
    // The tool result voices this refusal. Legacy delegations report theirs through commentary.
    if (this.active.size >= this.maxActive) return 'busy';
    const admission = this.handle(delegation);
    if (admission !== 'started') return admission;
    if (this.seenInTurn.size >= MAX_SEEN_REQUESTS) {
      const oldest = this.seenInTurn.values().next().value;
      if (oldest !== undefined) this.seenInTurn.delete(oldest);
    }
    this.seenInTurn.add(key);
    return admission;
  }

  /** Start work for a delegation. Never throws: every outcome ends in something the person hears. */
  handle(delegation: Delegation): Admission {
    if (this.active.has(delegation.id)) return 'duplicate';
    if (delegation.request === '') {
      this.voice.append('commentary', delegation.id, DIDNT_CATCH);
      return 'empty';
    }
    if (this.active.size >= this.maxActive) {
      this.voice.append('commentary', delegation.id, TOO_BUSY);
      return 'busy';
    }
    const controller = new AbortController();
    this.active.set(delegation.id, { controller, key: normalizeRequest(delegation.request) });
    const work = this.work(delegation, controller.signal).finally(() => {
      this.active.delete(delegation.id);
      this.running.delete(work);
      this.onActive(this.active.size);
    });
    this.running.add(work);
    this.onActive(this.active.size);
    return 'started';
  }

  /** The call is over: stop every task and say nothing more. */
  cancelAll(): void {
    for (const { controller } of this.active.values()) controller.abort();
  }

  /** Resolves when no task is running. Used on hang-up and in tests. */
  async whenIdle(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running]);
  }

  private async work(delegation: Delegation, signal: AbortSignal): Promise<void> {
    const { id } = delegation;
    // Each branch speaks at most once about the end, so a backend that reports `failed` and then
    // throws does not tell the person twice.
    let finished = false;
    const finish = (text: string | undefined): void => {
      if (finished || signal.aborted) return;
      finished = true;
      if (text !== undefined && text !== '') this.voice.append('commentary', id, text);
    };
    try {
      const task: BackendTask = { id, request: delegation.request, context: delegation.context };
      for await (const event of this.backend.run(task, signal)) {
        if (signal.aborted || finished) break;
        if (event.type === 'progress') this.voice.append('thinking', id, event.text);
        else if (event.type === 'say') this.voice.append('commentary', id, event.text);
        else if (event.type === 'status') this.voice.append('status', id, event.text);
        else if (event.type === 'done') finish(event.text);
        else finish(`That didn't work. ${event.message}`);
      }
      // A backend that simply ends has finished, even without saying so.
      finish(undefined);
    } catch {
      // The reason stays in the backend's own logs: a raw error is not something to read aloud.
      finish(COULDNT_FINISH);
    }
  }
}
