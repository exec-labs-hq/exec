/**
 * VoxSession — the bus-driven session controller (build order step 5).
 *
 * Replaces the Orchestrator: it owns the Kernel, attaches trace as the live
 * EventBus subscriber, and projects canonical events onto a UI Snapshot the Ink
 * components subscribe to. Voice-gated approval rides the kernel's `confirm`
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
import type { Provider, ProviderEvent } from '../providers/Provider.js';
import { DualChannelParser, stripDualChannelTags } from './dualChannelParser.js';
import { SentenceBuffer } from './sentenceBuffer.js';
import { SpeechScheduler, type SpeechKind } from './speechScheduler.js';
import { TraceSubscriber } from './traceSubscriber.js';
import { LiveHostController } from '../live/liveHostController.js';
import { WorkerEventArbiter, type WorkerSpeechIntent } from '../live/workerEventArbiter.js';
import type { LiveHostConversationState } from '../live/intent.js';
import {
  frameControlToDecision,
  parseLiveHostFrameText,
  type LiveHostFrameResult,
} from '../live/hostFrame.js';
import {
  buildBackgroundWorkerTaskPrompt,
  buildLiveHostRuntimePrompt,
  LIVE_HOST_RUNTIME_SYSTEM_PROMPT,
  type LiveHostRuntimePromptInput,
} from '../prompts/index.js';
import { TaskSupervisor, type TaskSnapshot } from '../workers/taskSupervisor.js';
import type { BackgroundWorkerTaskEvent, BackgroundWorkerTaskPhase } from '../workers/task.js';
import { createDefaultWorkerModelRouter, type WorkerModelRouter } from '../workers/modelRouter.js';
import {
  BackgroundWorkerRunner,
  type BackgroundWorkerRunResult,
} from '../workers/backgroundWorkerRunner.js';
import {
  type CurrentTurn,
  type LiveHostView,
  type PermissionView,
  type SessionClient,
  type Snapshot,
  type TaskEventView,
  type TaskView,
  type TranscriptItem,
  type ExecState,
  normalizeRecord,
} from '../protocol/client.js';

export type Approver = (action: string, command: string) => Promise<boolean>;

export interface SessionHooks {
  /** Speak a scheduled line through TTS/playback. Live Host owns what is queued. */
  onNarration?: (nt: NarrationTurn, opts?: { signal?: AbortSignal }) => Promise<void> | void;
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

interface PendingPermissionGate {
  deferred: Deferred<boolean>;
  view: PermissionView;
}

export class VoxSession implements SessionClient {
  /** The kernel this session owns and drives. Public ON PURPOSE for exactly
   * one external consumer: the sidecar entry (`src/sidecar/main.ts`) reads
   * `kernel.sessionId` for its `ready` line and subscribes to `kernel.bus`
   * to stream events to the native host. Do not re-privatize or wrap it
   * without updating that consumer. UI clients still must not touch it —
   * they get only the `SessionClient` seam (protocol/client.ts). */
  readonly kernel: Kernel;
  private trace: TraceSubscriber;
  private subscribers = new Set<(s: Snapshot) => void>();
  private snap: Snapshot;
  private running = false;
  private cancelled = false;
  private pendingPermission: PendingPermissionGate | null = null;
  private permissionTaskByToolCallId = new Map<string, string>();
  private tItem = 0;
  private answerParser = new DualChannelParser();
  private answerBuffer = new SentenceBuffer();
  private speech: SpeechScheduler;
  private tasks: TaskSupervisor;
  private liveHost: LiveHostController;
  private workerEvents: WorkerEventArbiter;
  private workerModelRouter: WorkerModelRouter;
  private worker: BackgroundWorkerRunner;
  private unsubscribeTaskSpeech: (() => void) | null = null;
  private activeWorkerTaskId: string | null = null;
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
    providers?: Provider[],
    sessionId?: string,
  ) {
    this.kernel = new Kernel(config, {
      sessionId,
      confirm: (req: ConfirmRequest) => this.handleConfirm(req),
      memory,
      providers,
    });
    this.tasks = new TaskSupervisor();
    this.workerEvents = new WorkerEventArbiter();
    this.workerModelRouter = createDefaultWorkerModelRouter(config);
    this.liveHost = new LiveHostController({
      tasks: this.tasks,
      workerModel: () => this.workerModelRouter.resolve({ role: 'coder' }).model.model,
      workerRoute: (role) => this.workerModelRouter.resolve({ role }),
    });
    this.snap = {
      sessionId: this.kernel.sessionId,
      state: 'idle',
      brain: config.brain,
      model: this.kernel.context.model, // clients read the model from here, never from kernel internals
      cwd: config.cwd,
      partial: '',
      currentTurn: null,
      history: [],
      transcript: [],
      liveHost: emptyLiveHostView(),
      tasks: [],
      sessionWorkspace: null,
      merge: emptyMergeView(),
      memoryActivity: emptyMemoryActivityView(),
      permission: null,
      error: null,
    };
    this.tasks.subscribe((tasks) => {
      this.set({
        tasks: tasks.map(taskSnapshotToView),
        liveHost: this.liveHostViewForTasks(tasks),
      });
    });
    this.unsubscribeTaskSpeech = this.tasks.subscribeEvents((event, task) => {
      this.onTaskEvent(event, task);
    });
    this.worker = new BackgroundWorkerRunner({
      tasks: this.tasks,
      execute: ({ task, signal }) => this.runBackgroundWorkerTask(task, signal),
      onActiveTaskChange: (taskId) => {
        this.activeWorkerTaskId = taskId;
        this.set({ liveHost: this.liveHostViewForTasks(this.tasks.snapshot()) });
      },
    });
    this.trace = new TraceSubscriber(this.kernel.bus, logger);
    this.speech = new SpeechScheduler({
      isCurrentEpoch: (epoch) => epoch === this.activeEpoch,
      speak: (nt, signal) => this.hooks.onNarration?.(nt, { signal }),
    });
  }

  async start(): Promise<void> {
    this.kernel.bus.subscribe((ev) => this.applyEventToUI(ev));
    this.trace.attach();
    await this.kernel.loadExtensions();
    // extensions may resolve/override the model — refresh the published value
    this.set({ model: this.kernel.context.model });
  }

  async stop(): Promise<void> {
    this.unsubscribeTaskSpeech?.();
    this.unsubscribeTaskSpeech = null;
    this.worker.stop();
    this.speech.cancelAll();
    this.trace.detach();
  }

  // --- UI subscription ----------------------------------------------------
  snapshot(): Snapshot {
    return this.snap;
  }

  /** Switch to a provider-compatible model tier for subsequent turns. */
  setModelProfile(profile: 'fast' | 'balanced' | 'powerful'): void {
    const models =
      this.snap.brain === 'anthropic'
        ? {
            fast: 'claude-haiku-4-5',
            balanced: 'claude-sonnet-4-6',
            powerful: 'claude-opus-4-6',
          }
        : {
            fast: 'gpt-4o-mini',
            balanced: 'gpt-4o',
            powerful: 'gpt-4.1',
          };
    this.kernel.context.model = models[profile];
    this.set({ model: models[profile] });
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

  setState(state: ExecState): void {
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
      .catch(() => undefined);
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

  /**
   * Route a finalized utterance through the live-host layer. This is the new
   * core path for real-time orchestration. It never waits on deep worker
   * execution; task-like utterances wake the background runner and return.
   */
  async handleLiveUtterance(text: string): Promise<void> {
    const utterance = text.trim();
    if (!utterance) return;
    this.addTranscript('you', 'you', utterance);
    this.set({
      liveHost: {
        ...this.snap.liveHost,
        state: 'routing',
      },
      partial: '',
    });

    const liveState = this.liveHostConversationState();
    const frame = await this.runLiveHostRuntime({
      utterance,
      state: liveState,
      inputKind: 'user_utterance',
    });
    if (!frame) {
      this.set({
        liveHost: {
          ...this.snap.liveHost,
          state: this.tasks.latestActive() ? 'working' : 'idle',
          lastIntent: 'keep_listening',
          lastSpoken: null,
        },
      });
      return;
    }

    const result = this.liveHost.applyModelDecision(
      utterance,
      frameControlToDecision(frame.control),
      liveState,
    );
    const decision = result.decision;
    const acceptedControl = decision.intent === frame.control.intent;
    const spoken = acceptedControl ? (frame.speech ?? undefined) : undefined;

    if (
      decision.intent === 'answer_permission' &&
      typeof decision.permissionApproved === 'boolean'
    ) {
      this.respondPermission(decision.permissionApproved);
    }
    if (decision.intent === 'stop_speaking') {
      this.speech.cancelAll();
    }
    if (decision.needsQuickAction) {
      if (this.running || this.worker.active) {
        if (spoken) this.speakLiveHost(spoken);
        this.set({
          liveHost: {
            ...this.snap.liveHost,
            state: 'working',
            lastIntent: decision.intent,
            lastSpoken: spoken ?? null,
          },
        });
        return;
      }
      if (spoken) this.speakLiveHost(spoken);
      await this.runQuickAction(decision.workerInstruction ?? utterance);
      this.set({
        liveHost: {
          ...this.snap.liveHost,
          state: this.tasks.latestActive() ? 'working' : 'idle',
          lastIntent: decision.intent,
          lastSpoken: null,
        },
      });
      return;
    }
    if (decision.needsWorker) this.worker.start();
    if (spoken) this.speakLiveHost(spoken);

    const activeTaskId =
      result.task?.id ??
      decision.taskId ??
      this.activeWorkerTaskId ??
      this.tasks.latestActive()?.id ??
      null;
    this.set({
      liveHost: {
        state: activeTaskId ? 'working' : 'idle',
        activeTaskId,
        lastIntent: decision.intent,
        lastSpoken: spoken ?? null,
        delegation: decision.delegation
          ? {
              mode: decision.delegation.mode,
              planningRecommended: decision.delegation.planningRecommended,
              confidence: decision.delegation.confidence,
              reasons: decision.delegation.reasons,
            }
          : null,
      },
    });
  }

  private liveHostConversationState(): LiveHostConversationState {
    return {
      mode: this.liveHostMode(),
      activeTaskId: this.snap.liveHost.activeTaskId ?? this.tasks.latestActive()?.id,
      activeTasks: this.snap.tasks
        .filter((task) => !isTerminalTaskState(task.state))
        .map((task) => ({
          id: task.id,
          title: task.title,
          state: task.state,
          progress: task.summary,
        })),
      pendingPermission: this.snap.permission
        ? {
            taskId: this.snap.permission.taskId ?? this.snap.liveHost.activeTaskId ?? undefined,
            action: this.snap.permission.action,
            command: this.snap.permission.command,
            risk: liveHostPermissionRisk(this.snap.permission.risk),
          }
        : undefined,
    };
  }

  private liveHostMode(): LiveHostConversationState['mode'] {
    if (this.snap.permission) return 'awaiting_permission';
    if (this.snap.state === 'listening') return 'listening';
    if (this.snap.state === 'narrating') return 'speaking';
    if (this.running || this.worker.active || this.tasks.latestActive()) return 'working';
    return 'idle';
  }

  private liveHostViewForTasks(tasks: readonly TaskSnapshot[]): LiveHostView {
    const activeTaskId =
      this.activeWorkerTaskId ??
      tasks.filter((task) => !isTerminalTaskState(task.state)).at(-1)?.id ??
      null;
    return {
      ...this.snap.liveHost,
      state: activeTaskId ? 'working' : 'idle',
      activeTaskId,
    };
  }

  private speakLiveHost(text: string): void {
    void this.queueSpoken(
      {
        text,
        refs: [],
        verbosity: this.loggerVerbosity(),
        divergence: 0,
        epoch: this.activeEpoch,
      },
      { transcript: true, kind: 'direct_answer', epoch: this.activeEpoch },
    );
  }

  private async runBackgroundWorkerTask(
    task: TaskSnapshot,
    signal: AbortSignal,
  ): Promise<BackgroundWorkerRunResult> {
    let finalText = '';
    let error = '';
    const toolNames = new Map<string, string>();
    const unsubscribe = this.kernel.bus.subscribe((ev) => {
      if (ev.meta.workerTaskId !== task.id) return;
      const payload = ev.payload as Record<string, unknown>;
      if (ev.type === 'reasoning') {
        const detail = compactTaskSummary(String(payload.text ?? ''), 260);
        if (detail) {
          this.tasks.markRunning(task.id, 'planning', 'thinking through the task', detail, {
            source: 'worker',
          });
        }
      }
      if (ev.type === 'assistant_text_final') {
        finalText = stripDualChannelTags(String(payload.text ?? ''));
      }
      if (ev.type === 'error') {
        error = String(payload.message ?? '');
      }
      if (ev.type === 'permission_request') {
        const toolCallId = typeof payload.toolCallId === 'string' ? payload.toolCallId : '';
        if (toolCallId) this.permissionTaskByToolCallId.set(toolCallId, task.id);
        this.tasks.waitForPermission(
          task.id,
          String(payload.action ?? 'permission'),
          String(payload.command ?? ''),
          {
            source: 'permission',
            risk: typeof payload.risk === 'string' ? payload.risk : undefined,
            toolCallId: toolCallId || undefined,
          },
        );
      }
      if (ev.type === 'tool_call') {
        const toolName = String(payload.name ?? 'tool');
        const toolCallId = String(payload.toolCallId ?? '');
        if (toolCallId) toolNames.set(toolCallId, toolName);
        this.tasks.markRunning(
          task.id,
          phaseForTool(toolName),
          `using ${toolName}`,
          formatWorkerToolDetail(toolName, normalizeRecord(payload.args)),
          {
            source: 'tool',
            toolName,
            toolCallId: toolCallId || undefined,
          },
        );
      }
      if (ev.type === 'tool_result') {
        const toolCallId = String(payload.toolCallId ?? '');
        const toolName = toolNames.get(toolCallId) ?? 'tool';
        const ok = Boolean(payload.ok);
        this.tasks.markRunning(
          task.id,
          phaseForTool(toolName),
          ok ? `${toolName} finished` : `${toolName} failed`,
          compactTaskSummary(String(payload.summary ?? ''), 500),
          {
            source: 'tool',
            toolName,
            toolCallId: toolCallId || undefined,
            verification: verificationForTool(toolName),
          },
        );
      }
    });

    const workerPrompt = buildBackgroundWorkerTaskPrompt({
      task: {
        id: task.id,
        title: task.title,
        instruction: task.instruction,
        model: task.model,
      },
      context: {
        cwd: this.snap.cwd,
        approvalMode: this.kernel.context.approvalMode,
        activeTaskIds: this.tasks
          .snapshot()
          .filter((item) => !isTerminalTaskState(item.state))
          .map((item) => item.id),
        constraints: [
          'The Live Host owns the real-time conversation.',
          'Use concise progress through task state; keep dense details in final output.',
          'Ask for approval before destructive or irreversible actions.',
        ],
      },
    });

    this.trace.setUtterance(task.instruction);
    try {
      await this.kernel.runTurn(workerPrompt, {
        signal,
        epoch: -1,
        textOnly: this.practice,
        meta: { workerTaskId: task.id, worker: 'background' },
      });
      this.trace.flush();
    } finally {
      unsubscribe();
    }

    if (signal.aborted) return { ok: false, summary: 'background worker cancelled' };
    if (error) {
      return {
        ok: false,
        summary: compactTaskSummary(error),
        detail: finalText ? compactTaskSummary(finalText, 500) : undefined,
      };
    }
    return {
      ok: true,
      summary: compactTaskSummary(finalText) || 'background worker completed',
      detail: finalText ? compactTaskSummary(finalText, 800) : undefined,
    };
  }

  private onTaskEvent(event: BackgroundWorkerTaskEvent, task: TaskSnapshot): void {
    const intents = this.workerEvents.arbitrate([{ event, task }], {
      suppressCancelledTaskId:
        event.state === 'cancelled' && this.snap.liveHost.lastIntent === 'cancel_task'
          ? event.taskId
          : null,
    });
    for (const intent of intents) void this.speakWorkerIntent(intent, event, task);
  }

  private async speakWorkerIntent(
    intent: WorkerSpeechIntent,
    event: BackgroundWorkerTaskEvent,
    task: TaskSnapshot,
  ): Promise<void> {
    if (intent.visualOnly) return;
    const frame = await this.runLiveHostRuntime({
      state: this.liveHostConversationState(),
      inputKind: 'worker_event',
      event: {
        intentReason: intent.reason,
        speechKind: intent.kind,
        task: taskSnapshotToView(task),
        lifecycleEvent: taskEventToView(event),
      },
    });
    const line = frame?.speech;
    if (!line) return;
    void this.queueSpoken(
      {
        text: line,
        refs: [],
        verbosity: this.loggerVerbosity(),
        divergence: 0,
        epoch: this.activeEpoch,
      },
      {
        transcript: true,
        kind: intent.kind,
        epoch: this.activeEpoch,
        dedupeKey: intent.dedupeKey,
        stalePolicy: intent.stalePolicy,
        cooldownMs: intent.cooldownMs,
      },
    );
  }

  private async runLiveHostRuntime(
    input: LiveHostRuntimePromptInput,
  ): Promise<LiveHostFrameResult | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2_500);
    let text = '';
    try {
      const provider = this.kernel.providers.get(this.snap.brain);
      const stream = provider.stream({
        model: this.kernel.context.model,
        system: LIVE_HOST_RUNTIME_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: buildLiveHostRuntimePrompt({ ...input, cwd: input.cwd ?? this.snap.cwd }),
          },
        ],
        tools: [],
        maxTokens: 420,
        signal: controller.signal,
      });
      for await (const event of stream) {
        if (event.kind === 'text') text += event.text;
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
    return parseLiveHostFrameText(stripDualChannelTags(text));
  }

  /** Voice layer reports ms from speak() start to first TTS byte; the turn's
   * FIRST report is the one that matters (time until exec became audible). */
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
    this.activeWorkerTaskId = null;
    this.pendingPermission = null;
    this.permissionTaskByToolCallId.clear();
    this.tasks.reset();
    this.answerParser.reset();
    this.answerBuffer.reset();
    this.set({
      currentTurn: null,
      partial: '',
      transcript: [],
      history: [],
      liveHost: emptyLiveHostView(),
      tasks: [],
      sessionWorkspace: null,
      merge: emptyMergeView(),
      memoryActivity: emptyMemoryActivityView(),
      permission: null,
      error: null,
      state: 'idle',
    });
  }

  // --- the turn -----------------------------------------------------------
  async runTurn(userText: string): Promise<void> {
    if (this.running || this.worker.active) return; // the kernel context is single-writer
    this.running = true;
    this.cancelled = false;
    try {
      await this.doTurn(userText, { recordUserTranscript: true });
    } finally {
      this.running = false;
    }
  }

  private async runQuickAction(userText: string): Promise<void> {
    if (this.running || this.worker.active) return;
    this.running = true;
    this.cancelled = false;
    try {
      await this.doTurn(userText, { recordUserTranscript: false });
    } finally {
      this.running = false;
    }
  }

  private async doTurn(userText: string, opts: { recordUserTranscript: boolean }): Promise<void> {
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
    if (opts.recordUserTranscript) this.addTranscript('you', 'you', userText);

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
      if (tokenOverlap(this.speculativeText, userText) >= 0.8) {
        adoptedStream = this.speculativeStream; // adopt ✅
      } else {
        this.speculativeAbort?.abort(); // cancel ❌ — tokens wasted, no audio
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
    // The kernel can finish streaming before queued answer or Live Host speech
    // has actually played. Keep the snapshot in `narrating` until the speech
    // channel drains, otherwise native clients hide the voice surface mid-reply.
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
        this.addTranscript("exec", "exec", stripDualChannelTags(String(p.text ?? '')));
        break;
      case 'assistant_text':
        this.addTranscript("exec", "exec", String(p.text ?? ''));
        break;
      case 'error':
        this.set({ state: 'error', error: String(p.message ?? ''), currentTurn: { ...cur } });
        this.addTranscript('error', 'error', String(p.message ?? ''));
        break;
    }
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
      { transcript: false, kind: 'direct_answer', epoch: this.activeEpoch },
    );
  }

  private queueSpoken(
    nt: NarrationTurn,
    opts: {
      transcript: boolean;
      kind: SpeechKind;
      epoch?: number;
      dedupeKey?: string;
      stalePolicy?: 'drop' | 'keep_if_terminal' | 'replace_same_key';
      cooldownMs?: number;
    },
  ): Promise<void> {
    const epoch = opts.epoch ?? nt.epoch ?? this.activeEpoch;
    if (epoch !== this.activeEpoch) return Promise.resolve();
    this.trace.addNarration(nt);
    if (opts.transcript) this.addTranscript("exec", "say", nt.text);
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
    return this.speech.enqueue(nt, epoch, {
      kind: opts.kind,
      dedupeKey: opts.dedupeKey,
      stalePolicy: opts.stalePolicy,
      cooldownMs: opts.cooldownMs,
    });
  }

  private loggerVerbosity(): NarrationTurn['verbosity'] {
    return this.kernel.context.config.verbosity;
  }

  // --- approval (§8.2) ----------------------------------------------------
  private async handleConfirm(req: ConfirmRequest): Promise<boolean> {
    const ownedTaskId =
      this.permissionTaskByToolCallId.get(req.id) ?? this.activeWorkerTaskId ?? undefined;
    const view: PermissionView = {
      action: req.action,
      command: req.command,
    };
    if (ownedTaskId) view.taskId = ownedTaskId;
    if (req.id) view.toolCallId = req.id;
    if (req.risk) view.risk = req.risk;

    if (this.hooks.approver) {
      const ok = await this.hooks.approver(req.action, req.command);
      this.recordPermission(view, ok, 'voice');
      return ok;
    }

    // The spoken prompt rides the scheduler as `permission`: it waits for an
    // in-flight direct answer, outranks progress/narration, and a barge-in
    // (cancelAll / epoch bump) drops it instead of talking over the user.
    const epoch = this.activeEpoch;
    // The Deferred exists BEFORE the spoken prompt: the kernel's
    // permission_request event has already told clients (Ink, the sidecar
    // host) about the gate, so an approval can land while the prompt is
    // still playing — respondPermission must have something to resolve from
    // the moment the gate is announced, or an early click is silently
    // dropped and the turn wedges forever on an unresolvable gate.
    const pending = new Deferred<boolean>();
    this.pendingPermission = { deferred: pending, view };

    const permissionFrame = await this.runLiveHostRuntime({
      state: {
        ...this.liveHostConversationState(),
        mode: 'awaiting_permission',
        pendingPermission: {
          taskId: ownedTaskId,
          action: req.action,
          command: req.command,
          risk: liveHostPermissionRisk(req.risk),
        },
      },
      inputKind: 'permission_request',
      event: {
        action: req.action,
        command: req.command,
        risk: req.risk,
        taskId: ownedTaskId,
        toolCallId: req.id,
      },
    });
    if (permissionFrame?.speech) {
      await this.queueSpoken(
        {
          text: permissionFrame.speech,
          refs: [],
          verbosity: this.loggerVerbosity(),
          divergence: 0,
          epoch,
        },
        { transcript: true, kind: 'permission', epoch, dedupeKey: `permission:${req.id}` },
      );
    }
    // Barge-in while the prompt was queued or speaking: deny instead of
    // entering an `awaiting` state the interrupt already tore down.
    // (interrupt() also resolved `pending` with false — same verdict.)
    if (epoch !== this.activeEpoch) {
      if (this.pendingPermission?.deferred === pending) this.pendingPermission = null;
      this.recordPermission(view, false, 'interrupt');
      return false;
    }
    this.set({ state: 'awaiting', permission: view });
    const ok = await pending.promise;
    if (this.pendingPermission?.deferred === pending) this.pendingPermission = null;
    if (view.toolCallId) this.permissionTaskByToolCallId.delete(view.toolCallId);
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
    this.pendingPermission?.deferred.resolve(approved);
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
    this.pendingPermission?.deferred.resolve(false);
    this.pendingPermission = null;
    this.set({ state: 'idle', permission: null });
  }
}

function emptyLiveHostView(): LiveHostView {
  return {
    state: 'idle',
    activeTaskId: null,
    lastIntent: null,
    lastSpoken: null,
    delegation: null,
  };
}

function emptyMergeView(): Snapshot['merge'] {
  return {
    state: 'idle',
    activeWorkerId: null,
    summary: null,
    userActionRequired: false,
  };
}

function emptyMemoryActivityView(): Snapshot['memoryActivity'] {
  return {
    lastWrite: null,
    lastRead: null,
    usedNotes: 0,
  };
}

function taskSnapshotToView(task: TaskSnapshot): TaskView {
  return {
    id: task.id,
    title: task.title,
    instruction: task.instruction,
    model: task.model,
    workerRole: task.workerRole,
    modelAssignment: task.modelAssignment,
    toolPolicy: task.toolPolicy,
    state: task.state,
    phase: task.phase,
    summary: task.summary,
    detail: task.detail,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    recentEvents: task.recentEvents.map(taskEventToView),
  };
}

function taskEventToView(event: TaskSnapshot['recentEvents'][number]): TaskEventView {
  return {
    taskId: event.taskId,
    state: event.state,
    phase: event.phase,
    summary: event.summary,
    ts: event.ts,
    detail: event.detail,
    source: event.source,
    toolName: event.toolName,
    toolCallId: event.toolCallId,
    verification: event.verification,
    risk: event.risk,
  };
}

function isTerminalTaskState(state: TaskView['state']): boolean {
  return state === 'completed' || state === 'cancelled' || state === 'failed';
}

function liveHostPermissionRisk(
  risk: PermissionView['risk'],
): NonNullable<LiveHostConversationState['pendingPermission']>['risk'] {
  if (risk === 'irreversible') return 'irreversible';
  if (risk === 'destructive') return 'destructive';
  return 'safe';
}

function compactTaskSummary(text: string, limit = 180): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= limit) return cleaned;
  return `${cleaned.slice(0, Math.max(0, limit - 3))}...`;
}

function phaseForTool(toolName: string): BackgroundWorkerTaskPhase {
  if (/read|search|grep|find|list|memory/i.test(toolName)) return 'reading';
  if (/write|edit|patch|fs|bash|git/i.test(toolName)) return 'editing';
  if (/test|check|lint|build/i.test(toolName)) return 'testing';
  return 'planning';
}

function verificationForTool(toolName: string): string | undefined {
  return /test|check|lint|build/i.test(toolName) ? toolName : undefined;
}

function formatWorkerToolDetail(toolName: string, args: Record<string, unknown>): string {
  return compactTaskSummary(formatCall(toolName, args), 500);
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
