/**
 * VoxSession — the bus-driven session controller (build order step 5).
 *
 * Replaces the Orchestrator: it owns the Kernel, attaches narration + trace as
 * EventBus subscribers, and projects canonical events onto a UI Snapshot the
 * Ink components subscribe to. Voice-gated approval rides the kernel's `confirm`
 * seam. Runs identically headless and under the UI.
 *
 * This is the in-process implementation of `SessionClient` (protocol/client.ts,
 * PLAN §3): clients see only Snapshot + the command methods; everything else in
 * here is private core machinery.
 */

import type { VoxConfig } from '../config.js';
import { Kernel, type ConfirmRequest } from '../kernel/Kernel.js';
import type { MemoryClient } from '../memory/MemoryClient.js';
import { shouldPrefetch } from '../memory/prefetch.js';
import type { MemorySearchHit } from '../memory/types.js';
import {
  type NarrationTurn,
  type Permission,
  type Timings,
  emptyTimings,
  TraceLogger,
} from './traceLogger.js';
import type { CanonicalEvent } from './events.js';
import type { ProviderEvent } from '../providers/Provider.js';
import { DualChannelParser, stripDualChannelTags } from './dualChannelParser.js';
import { NarrationSubscriber } from './narrationSubscriber.js';
import { SentenceBuffer } from './sentenceBuffer.js';
import { SpeechScheduler, type SpeechPriority } from './speechScheduler.js';
import { TraceSubscriber } from './traceSubscriber.js';
import {
  type CurrentTurn,
  type PermissionView,
  type SessionClient,
  type Snapshot,
  type TranscriptItem,
  type VoxState,
  normalizeRecord,
} from '../protocol/client.js';

export type Approver = (action: string, command: string) => Promise<boolean>;

export interface SessionHooks {
  /** speak a narration line (TTS). */
  onNarration?: (nt: NarrationTurn, opts?: { signal?: AbortSignal }) => Promise<void> | void;
  /** speak the confirmation prompt before awaiting the user. */
  onPermissionPrompt?: (action: string, command: string) => Promise<void> | void;
  /** direct approver (voice yes/no); when absent the UI resolves via
   * respondPermission while in the `awaiting` state. */
  approver?: Approver;
}

class Deferred<T> {
  promise: Promise<T>;
  resolve!: (v: T) => void;
  constructor() {
    this.promise = new Promise((res) => (this.resolve = res));
  }
}

export class VoxSession implements SessionClient {
  /** The kernel this session owns and drives. Public ON PURPOSE for exactly
   * one external consumer: the sidecar entry (`src/sidecar/main.ts`) reads
   * `kernel.sessionId` for its `ready` line and subscribes to `kernel.bus`
   * to stream events to the native host. Do not re-privatize or wrap it
   * without updating that consumer. UI clients still must not touch it —
   * they get only the `SessionClient` seam (protocol/client.ts). */
  readonly kernel: Kernel;
  private narration: NarrationSubscriber;
  private trace: TraceSubscriber;
  private subscribers = new Set<(s: Snapshot) => void>();
  private snap: Snapshot;
  private running = false;
  private cancelled = false;
  private pendingPermission: Deferred<boolean> | null = null;
  private tItem = 0;
  private answerParser = new DualChannelParser();
  private answerBuffer = new SentenceBuffer();
  private speech: SpeechScheduler;
  private activeEpoch = 0;
  private activeAbort: AbortController | null = null;
  /** Onboarding text-only mode: run the turn but advertise no tools, so the
   * agent replies in prose and never acts. Paired with the dialogue muting its
   * voice, this lets the wizard demo a real reply with no audio and no actions. */
  private practice = false;
  /** First time-to-first-audio seen this turn (ms); null until TTS speaks. */
  private ttsTtfaMs: number | null = null;

  private lastPrefetchPartial = '';

  // --- speculative LLM state (Phase 4: speculative Claude kickoff) ----------
  /** In-flight speculative stream opened at turn_end before speech_final. */
  private speculativeStream: AsyncIterable<ProviderEvent> | null = null;
  /** The partial text that was sent to open the speculative stream. */
  private speculativeText = '';
  /** AbortController to cancel a speculative stream if the overlap check fails. */
  private speculativeAbort: AbortController | null = null;

  constructor(
    config: VoxConfig,
    private logger: TraceLogger,
    private hooks: SessionHooks = {},
    memory?: MemoryClient,
  ) {
    this.kernel = new Kernel(config, {
      confirm: (req: ConfirmRequest) => this.handleConfirm(req),
      memory,
    });
    this.snap = {
      state: 'idle',
      brain: config.brain,
      model: this.kernel.context.model, // clients read the model from here, never from kernel internals
      cwd: config.cwd,
      partial: '',
      currentTurn: null,
      history: [],
      transcript: [],
      permission: null,
      error: null,
    };
    this.trace = new TraceSubscriber(this.kernel.bus, logger);
    // Stale-epoch gate: steps whose epoch predates the last barge-in are
    // dropped before the narration LLM call; epoch-less steps (replay) pass.
    this.narration = new NarrationSubscriber(
      this.kernel.bus,
      config,
      (nt) => this.onNarration(nt),
      (epoch) => epoch === undefined || epoch === this.activeEpoch,
    );
    this.speech = new SpeechScheduler({
      isCurrentEpoch: (epoch) => epoch === this.activeEpoch,
      speak: (nt, signal) => this.hooks.onNarration?.(nt, { signal }),
    });
  }

  async start(): Promise<void> {
    this.kernel.bus.subscribe((ev) => this.applyEventToUI(ev));
    this.trace.attach();
    this.narration.attach();
    await this.kernel.loadExtensions();
    // extensions may resolve/override the model — refresh the published value
    this.set({ model: this.kernel.context.model });
  }

  async stop(): Promise<void> {
    this.speech.cancelAll();
    this.narration.detach();
    this.trace.detach();
  }

  // --- UI subscription ----------------------------------------------------
  snapshot(): Snapshot {
    return this.snap;
  }

  subscribe(cb: (s: Snapshot) => void): () => void {
    this.subscribers.add(cb);
    cb(this.snap);
    return () => this.subscribers.delete(cb);
  }

  private set(patch: Partial<Snapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const cb of this.subscribers) cb(this.snap);
  }

  setState(state: VoxState): void {
    this.set({ state });
  }

  setPartial(partial: string): void {
    this.set({ partial });
  }

  /** Wired to `DialogueController`'s `onPartialTranscript` hook (feature spec
   * T10 "Add safe voice prefetch"). Applies the stable-partial gate, then
   * fires a best-effort `memory.prefetch` tagged with the CURRENT epoch so a
   * barge-in (which bumps the epoch) makes any in-flight prefetch moot —
   * `consumePrefetch` in `ContextBuilder` only ever reads the epoch the final
   * turn actually runs under. Never awaited; never throws into the caller. */
  onStablePartial(partial: string): void {
    if (!shouldPrefetch(this.lastPrefetchPartial, partial)) return;
    this.lastPrefetchPartial = partial;
    // `doTurn`/`interrupt` both do `++this.activeEpoch` before running/
    // invalidating a turn, so "the epoch the NEXT turn gets" is always
    // current+1. If a barge-in lands between now and dispatch, the guess is
    // simply wrong and `consumePrefetch` finds nothing for that epoch — a
    // missed prefetch, never a wrong one.
    const epoch = this.activeEpoch + 1;
    void this.kernel.context.memory
      .prefetch({ partial, epoch, scope: this.kernel.context.memoryScope })
      .catch(() => {});
  }

  /**
   * Called by DialogueController at turn_end with the last Deepgram interim.
   * Opens an LLM stream speculatively so Claude is already running when
   * speech_final arrives. runTurn() will adopt it (saves 100–300ms) or
   * cancel it (overlap check failed — only input tokens wasted, no audio).
   * Never throws — the dialogue loop must never see exceptions from here.
   */
  startSpeculative(lastInterim: string): void {
    // Cancel any previous orphaned speculation (e.g. user barged in).
    this.speculativeAbort?.abort();
    this.speculativeAbort = new AbortController();
    this.speculativeText = lastInterim;
    this.speculativeStream = this.kernel.openSpeculativeStream(
      lastInterim,
      this.speculativeAbort.signal,
    );
  }

  // --- meeting assist (feature spec T13 — infrastructure only) ------------
  // Thin passthrough to `kernel.meetingAssist`: a future meeting-mode capture
  // path (not built by this feature; see the feature spec's non-goals) will
  // call `startMeetingAssist()`/`ingestMeetingPhrase()`/`stopMeetingAssist()`
  // and a hotkey handler will call `meetingContext()`. None of this dispatches
  // agent turns or touches the voice dialogue state machine.

  startMeetingAssist(): void {
    this.kernel.meetingAssist.start();
  }

  stopMeetingAssist(): void {
    this.kernel.meetingAssist.stop();
  }

  get meetingAssistActive(): boolean {
    return this.kernel.meetingAssist.active;
  }

  /** Feed one finalized phrase into the meeting-assist rolling buffer. A
   * no-op unless meeting assist is active. */
  ingestMeetingPhrase(text: string): void {
    this.kernel.meetingAssist.ingest(text);
  }

  /** Hotkey/explicit-ask seam: bounded, validated context for what's relevant
   * right now in the rolling buffer. */
  async meetingContext(): Promise<MemorySearchHit[]> {
    return this.kernel.meetingAssist.getContext();
  }

  /** Explicit opt-in durable write — the only way a meeting-assist session
   * persists anything. */
  commitMeetingNote(text: string, opts?: { tags?: string[]; importance?: number }): void {
    this.kernel.meetingAssist.commitNote(text, opts);
  }

  setError(message: string): void {
    this.set({ state: 'error', error: message, partial: '' });
    this.addTranscript('error', 'error', message);
  }

  get busy(): boolean {
    return this.running;
  }

  /** Voice layer reports ms from speak() start to first TTS byte; the turn's
   * FIRST report is the one that matters (time until vox became audible). */
  noteTtsTtfa(ms: number): void {
    if (this.ttsTtfaMs === null) this.ttsTtfaMs = ms;
  }

  /** Append a finalized line to the scrollable transcript. */
  private addTranscript(kind: TranscriptItem['kind'], label: string, text: string): void {
    const t = text.trim();
    if (!t) return;
    this.set({
      transcript: [...this.snap.transcript, { id: String(this.tItem++), kind, label, text: t }],
    });
  }

  /** Toggle onboarding text-only mode: the next turns advertise no tools, so
   * the agent replies in prose without acting. The dialogue mutes voice
   * separately; together they make the wizard's tutorials a safe demo. */
  setPractice(on: boolean): void {
    this.practice = on;
  }

  /** Wipe the conversation to a clean slate: LLM context, transcript, history,
   * and the in-flight turn. The onboarding tutorials run real (text-only) turns
   * on THIS session; calling reset when the wizard finishes keeps the practice
   * exchange completely out of the user's real Live session — nothing carries
   * over, in the UI or in the model's memory. Broadcasts the cleared snapshot. */
  reset(): void {
    this.kernel.reset();
    this.answerParser.reset();
    this.answerBuffer.reset();
    this.set({
      currentTurn: null,
      partial: '',
      transcript: [],
      history: [],
      permission: null,
      error: null,
      state: 'idle',
    });
  }

  // --- the turn -----------------------------------------------------------
  async runTurn(userText: string): Promise<void> {
    if (this.running) return; // one turn at a time
    this.running = true;
    this.cancelled = false;
    try {
      await this.doTurn(userText);
    } finally {
      this.running = false;
    }
  }

  private async doTurn(userText: string): Promise<void> {
    const epoch = ++this.activeEpoch;
    const controller = new AbortController();
    this.activeAbort = controller;
    const turnId = this.snap.history.length + 1;
    const cur: CurrentTurn = {
      turnId,
      utterance: userText,
      spoken: [],
      tools: [],
      reasoning: [],
    };
    this.set({ currentTurn: cur, partial: '', state: 'thinking', error: null });
    this.addTranscript('you', 'you', userText);

    this.trace.setUtterance(userText);
    this.ttsTtfaMs = null; // each turn measures its own first spoken audio
    const t0 = performance.now();

    // --- speculative stream adoption -------------------------------------
    // If startSpeculative() fired at turn_end, check whether the final
    // transcript is close enough to what we sent speculatively. If yes,
    // adopt the already-running stream (saves 100–300ms LLM cold-start).
    // If no, abort it and let kernel.runTurn open a fresh one.
    let adoptedStream: AsyncIterable<ProviderEvent> | null = null;
    if (this.speculativeStream && this.speculativeText) {
      if (tokenOverlap(this.speculativeText, userText) >= 0.80) {
        adoptedStream = this.speculativeStream; // adopt ✅
      } else {
        this.speculativeAbort?.abort();          // cancel ❌ — tokens wasted, no audio
      }
    }
    // Always clear after every runTurn regardless of adoption.
    this.speculativeStream = null;
    this.speculativeText = '';
    this.speculativeAbort = null;
    // ---------------------------------------------------------------------

    // emits turn_start … turn_end on the bus; textOnly drops tools in practice mode
    await this.kernel.runTurn(userText, {
      signal: controller.signal,
      epoch,
      textOnly: this.practice,
      speculativeStream: adoptedStream,
    });
    if (epoch !== this.activeEpoch) return;
    // The kernel can finish streaming before queued answer/narration audio has
    // actually played. Keep the snapshot in `narrating` until the speech
    // channel drains, otherwise native clients hide the voice surface mid-reply.
    await this.narration.whenIdle();
    await this.speech.whenIdle();
    if (epoch !== this.activeEpoch) return;

    const timings: Timings = emptyTimings();
    timings.roundTripMs = performance.now() - t0;
    timings.ttsTtfaMs = this.ttsTtfaMs ?? 0; // 0 = nothing was spoken this turn
    this.trace.setTimings(timings);
    const rec = this.trace.flush();

    const actions = rec ? rec.agentEvents.filter((e) => e.type === 'tool_result').length : 0;
    const outcome = this.cancelled
      ? 'interrupted'
      : this.snap.error || cur.tools.some((t) => t.status === 'failed')
        ? 'error'
        : 'done';
    this.set({
      history: [...this.snap.history, { turnId, utterance: userText, actions, outcome }],
      state: this.snap.error ? 'error' : 'idle',
      permission: null,
    });
    if (this.activeAbort === controller) this.activeAbort = null;
  }

  // --- bus → UI projection ------------------------------------------------
  private applyEventToUI(ev: CanonicalEvent): void {
    const epoch = typeof ev.meta.epoch === 'number' ? ev.meta.epoch : this.activeEpoch;
    if (epoch !== this.activeEpoch) return;
    const cur = this.snap.currentTurn;
    if (!cur) return;
    const p = ev.payload as Record<string, any>;
    switch (ev.type) {
      case 'reasoning':
        cur.reasoning.push(String(p.text ?? ''));
        this.set({ state: 'thinking', currentTurn: { ...cur } });
        break;
      case 'turn_start':
        this.answerParser.reset();
        this.answerBuffer.reset();
        break;
      case 'tool_call':
        cur.tools.push({
          id: String(p.toolCallId ?? ''),
          name: String(p.name ?? ''),
          args: normalizeRecord(p.args),
          summary: '',
          raw: null,
          status: 'pending',
        });
        this.set({ state: 'acting', currentTurn: { ...cur } });
        this.addTranscript(
          'tool',
          'tool',
          formatCall(String(p.name ?? 'tool'), normalizeRecord(p.args)),
        );
        break;
      case 'tool_result': {
        const line = cur.tools.find((t) => t.id === p.toolCallId);
        if (line) {
          line.status = p.ok ? 'ok' : 'failed';
          line.summary = String(p.summary ?? '');
          line.raw = p.raw ?? null;
        }
        this.set({ currentTurn: { ...cur } });
        this.addTranscript(
          p.ok ? 'result' : 'error',
          p.ok ? 'ok' : 'failed',
          String(p.summary ?? (p.ok ? 'done' : 'failed')),
        );
        break;
      }
      case 'assistant_text_delta':
        for (const text of this.answerBuffer.push(
          this.answerParser.push(String(p.text ?? '')).spoken,
        )) {
          this.speakAnswerChunk(text, ev.seq);
        }
        break;
      case 'assistant_text_final':
        for (const text of this.answerBuffer.push(this.answerParser.flush().spoken)) {
          this.speakAnswerChunk(text, ev.seq);
        }
        for (const text of this.answerBuffer.flush()) {
          this.speakAnswerChunk(text, ev.seq);
        }
        this.addTranscript('vox', 'vox', stripDualChannelTags(String(p.text ?? '')));
        break;
      case 'assistant_text':
        this.addTranscript('vox', 'vox', String(p.text ?? ''));
        break;
      case 'error':
        this.set({ state: 'error', error: String(p.message ?? ''), currentTurn: { ...cur } });
        this.addTranscript('error', 'error', String(p.message ?? ''));
        break;
    }
  }

  private onNarration(nt: NarrationTurn): Promise<void> {
    return this.queueSpoken(nt, {
      transcript: true,
      priority: 'narration',
      epoch: nt.epoch,
    });
  }

  private speakAnswerChunk(text: string, seq: number): void {
    void this.queueSpoken(
      {
        text,
        refs: [seq],
        verbosity: this.loggerVerbosity(),
        divergence: 0,
        epoch: this.activeEpoch,
      },
      { transcript: false, priority: 'answer', epoch: this.activeEpoch },
    );
  }

  private queueSpoken(
    nt: NarrationTurn,
    opts: { transcript: boolean; priority: SpeechPriority; epoch?: number },
  ): Promise<void> {
    const epoch = opts.epoch ?? nt.epoch ?? this.activeEpoch;
    if (epoch !== this.activeEpoch) return Promise.resolve();
    this.trace.addNarration(nt);
    if (opts.transcript) this.addTranscript('vox', 'say', nt.text);
    const cur = this.snap.currentTurn;
    if (cur) {
      cur.spoken.push({ text: nt.text, divergence: nt.divergence });
      // Never overwrite `awaiting`: while a permission gate is open the
      // kernel is parked on the confirm seam, so no later event would restore
      // the state — a late narration line flipping the snapshot to
      // 'narrating' would make clients drop their Deny/Allow surface while
      // the turn is still blocked on it.
      const state = this.snap.state === 'awaiting' ? 'awaiting' : 'narrating';
      this.set({ state, currentTurn: { ...cur } });
    }
    return this.speech.enqueue(nt, epoch, opts.priority);
  }

  private loggerVerbosity(): NarrationTurn['verbosity'] {
    return this.kernel.context.config.verbosity;
  }

  // --- approval (§8.2) ----------------------------------------------------
  private async handleConfirm(req: ConfirmRequest): Promise<boolean> {
    const view: PermissionView = { action: req.action, command: req.command };

    if (this.hooks.approver) {
      const ok = await this.hooks.approver(req.action, req.command);
      this.recordPermission(view, ok, 'voice');
      return ok;
    }

    // The spoken prompt rides the scheduler at 'permission' priority: it waits
    // for an in-flight answer chunk, outranks narration, and a barge-in
    // (cancelAll / epoch bump) drops it instead of talking over the user.
    // onPermissionPrompt stays the speaking implementation, as a per-job
    // override. We await the enqueue so `awaiting` starts after the prompt.
    const epoch = this.activeEpoch;
    // The Deferred exists BEFORE the spoken prompt: the kernel's
    // permission_request event has already told clients (Ink, the sidecar
    // host) about the gate, so an approval can land while the prompt is
    // still playing — respondPermission must have something to resolve from
    // the moment the gate is announced, or an early click is silently
    // dropped and the turn wedges forever on an unresolvable gate.
    const pending = new Deferred<boolean>();
    this.pendingPermission = pending;
    const prompt = this.hooks.onPermissionPrompt;
    if (prompt) {
      await this.speech.enqueue(
        {
          text: `needs permission: ${req.action}`,
          refs: [],
          verbosity: this.loggerVerbosity(),
          divergence: 0,
          epoch,
        },
        epoch,
        'permission',
        () => prompt(req.action, req.command),
      );
    }
    // Barge-in while the prompt was queued or speaking: deny instead of
    // entering an `awaiting` state the interrupt already tore down.
    // (interrupt() also resolved `pending` with false — same verdict.)
    if (epoch !== this.activeEpoch) {
      if (this.pendingPermission === pending) this.pendingPermission = null;
      this.recordPermission(view, false, 'interrupt');
      return false;
    }
    this.set({ state: 'awaiting', permission: view });
    const ok = await pending.promise;
    if (this.pendingPermission === pending) this.pendingPermission = null;
    this.set({ state: 'acting', permission: null });
    this.recordPermission(view, ok, 'keypress');
    return ok;
  }

  private recordPermission(view: PermissionView, ok: boolean, via: string): void {
    const perm: Permission = {
      action: view.action,
      command: view.command,
      decision: ok ? 'approved' : 'denied',
      via,
    };
    this.trace.addPermission(perm);
  }

  /** UI/voice resolves a pending `awaiting` permission. */
  respondPermission(approved: boolean): void {
    this.pendingPermission?.resolve(approved);
  }

  /** Barge-in: abort the active provider/tool turn and deny any open confirmation. */
  async interrupt(said = ''): Promise<void> {
    this.cancelled = true;
    this.activeEpoch += 1;
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.speech.cancelAll();
    this.running = false;
    this.answerParser.reset();
    this.answerBuffer.reset();
    if (this.logger.active && said) this.trace.addInterrupt({ atSeq: -1, said });
    this.pendingPermission?.resolve(false);
    this.set({ state: 'idle', permission: null });
  }
}

/** Compact one-line "name  k: v, k: v" rendering of a tool call. */
function formatCall(name: string, args: Record<string, unknown>): string {
  const a = Object.entries(args)
    .slice(0, 3)
    .map(([k, v]) => {
      const s = typeof v === 'string' ? v : JSON.stringify(v);
      return `${k}: ${s.length > 60 ? s.slice(0, 59) + '…' : s}`;
    })
    .join(', ');
  return a ? `${name}  ${a}` : name;
}

// --- speculative stream helpers ---------------------------------------------

/**
 * Jaccard-style token overlap ratio between two strings [0, 1].
 * Used to decide whether a speculative Claude stream (opened on the last
 * Deepgram interim) is close enough to the final transcript to adopt.
 * Reuses the same tokenisation as memory/prefetch.ts — dependency-free.
 */
function tokenOverlap(a: string, b: string): number {
  const tokensA = toTokenSet(a);
  const tokensB = toTokenSet(b);
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const t of tokensB) if (tokensA.has(t)) overlap++;
  const union = new Set([...tokensA, ...tokensB]).size;
  return union === 0 ? 0 : overlap / union;
}

function toTokenSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 1),
  );
}
