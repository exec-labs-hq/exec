import { DesktopTools } from './DesktopTools.js';
import { createLiveSession } from './createLiveSession.js';
import { delegateVoice } from './delegateVoice.js';
import { rms } from './level.js';
import { sendSilence, sleep } from './liveUtil.js';
import { LiveCall } from './LiveCall.js';
import type { LiveSession, LiveState } from './LiveSession.js';
import { LiveUplink } from './LiveUplink.js';
import { Narrator } from './Narrator.js';
import { Playback } from './Playback.js';
import { PreBuffer } from './PreBuffer.js';
import { RemoteBackend } from './RemoteBackend.js';
import { runLiveTool } from './runLiveTool.js';
import { TaskVoice } from './TaskVoice.js';
import { TurnActivity } from './TurnActivity.js';
import { ToolCalls } from './ToolCalls.js';
import { TurnGate } from './TurnGate.js';
import { TranscriptInterruption } from './TranscriptInterruption.js';
import type { EndReason, LiveVoiceInputDeps, UpdateKind } from './voiceInputTypes.js';
import { spokenText } from './spoken.js';

export type { EndReason, LiveVoiceInputDeps, UpdateKind } from './voiceInputTypes.js';
const CONNECT_ATTEMPTS = 2;
export class LiveVoiceInput {
  private session: LiveSession | null = null;
  private call: LiveCall | null = null;
  private sessionId = '';
  private connecting: Promise<boolean> | null = null;
  private dialing: LiveSession | null = null;
  private dialGeneration = 0;
  private dialFailed = false;
  private micOpen = false;
  private pushToTalk = false;
  private stopped = false;
  private tools: ToolCalls | null = null;
  private taskVoice: TaskVoice | null = null;
  private readonly desktop = new DesktopTools();
  private readonly turnGate = new TurnGate();
  private readonly preBuffer: PreBuffer;
  private readonly activity: TurnActivity;
  private readonly uplink = new LiveUplink(() => this.inputFailed());
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly playback: Playback;
  private readonly backend: RemoteBackend;
  private readonly narrator: Narrator;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly interruptions = new TranscriptInterruption(() => {
    this.playback.takeFloor(); this.activity.turnEnded();
  });

  constructor(private readonly deps: LiveVoiceInputDeps) {
    this.preBuffer = new PreBuffer(deps.preBufferMs);
    this.activity = new TurnActivity((thinking) => deps.onThinking?.(thinking), deps.thinkingTimeoutMs);
    this.narrator = new Narrator({
      ask: (text) => {
        if (this.session?.state !== 'live') return false;
        this.playback.expectVoice();
        return this.session.requestNarration(text);
      },
      onPhase: (id, phase) => deps.onNarration?.(id, phase),
      isSpeaking: () => !this.playback.open || this.playback.speaking || this.playback.pending || this.playback.responding,
    });
    this.playback = new Playback({
      substrate: deps.substrate,
      onSpeaking: (speaking) => {
        if (!this.micOpen) {
          if (speaking) this.session?.mute();
          else this.session?.unmute();
        }
        this.activity.setAudible(speaking);
        // The badge can rest before a reply ends; TaskVoice also checks the reply's quiet boundary.
        if (!speaking) this.taskVoice?.release();
        deps.onSpeaking(speaking);
      },
      lines: this.narrator.asLines(),
      touch: () => this.touch(),
      onOpen: () => { this.taskVoice?.release(); if (!this.playback.responding) this.narrator.voiceStopped(); },
      ...(deps.floorGraceMs !== undefined ? { floorGraceMs: deps.floorGraceMs } : {}),
      ...(deps.lineEndQuietMs !== undefined ? { lineEndQuietMs: deps.lineEndQuietMs } : {}),
      ...(deps.playoutBufferMs !== undefined ? { playoutBufferMs: deps.playoutBufferMs } : {}),
    });
    this.backend = new RemoteBackend((task) => { this.touch(); deps.onRequest(task, this.sessionId); }, deps.taskTimeoutMs);
  }
  start(): void {
    this.unsubscribers.push(
      this.deps.substrate.onFrame((pcm) => this.onMic(pcm)),
      this.deps.substrate.onSpeechStart(() => {
        // A late native event after the microphone closed is not the person: it must not cut the reply.
        if (!this.micOpen) return;
        this.turnGate.markSpeechDetected();
        if (this.pushToTalk) { this.playback.takeFloor(); this.activity.turnEnded(); }
        else this.interruptions.begin(this.session?.lastInputEndMs ?? null);
        if (!this.pushToTalk && this.deps.substrate.onSpeechEnd) this.activity.setVadSpeaking(true);
        if (!this.dialFailed) this.forwardFrames(this.turnGate.flushIfConfirmed());
      }),
    );
    const onSpeechEnd = this.deps.substrate.onSpeechEnd?.(() => this.onSpeechEnd());
    if (onSpeechEnd) this.unsubscribers.push(onSpeechEnd);
  }
  async stop(): Promise<void> {
    this.stopped = true;
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    await this.hangUp('stopped');
  }
  async endCall(): Promise<void> { this.preBuffer.clear(); await this.hangUp('stopped'); }

  micOpened(pushToTalk = true): void {
    this.interruptions.reset();
    this.micOpen = true;
    this.pushToTalk = pushToTalk;
    this.dialFailed = false;
    this.clearIdle();
    this.turnGate.open(pushToTalk, this.deps.minSpeechMs ?? 0);
    this.activity.openTurn(pushToTalk);
    this.session?.unmute();
    if (pushToTalk) this.playback.takeFloor();
    if ((this.deps.minSpeechMs ?? 0) <= 0) void this.connect();
  }

  micClosed(): void {
    this.interruptions.reset();
    this.micOpen = false;
    this.activity.closeTurn(!this.dialFailed && !this.stopped);
    this.playback.releaseFloor();
    if (this.playback.speaking) this.session?.mute();
    if (this.session?.state === 'live' && this.turnGate.shouldSendTail()
      && !sendSilence(this.session, this.deps.tailSilenceMs ?? 1500)) this.inputFailed();
    if (!this.turnGate.shouldSendTail()) this.preBuffer.clear();
    this.touch();
  }

  update(taskId: string, kind: UpdateKind, text: string): void {
    const said = spokenText(text);
    this.touch();
    if (kind === 'failed') this.backend.update(taskId, { type: 'failed', message: said });
    else if (kind === 'done') this.backend.update(taskId, { type: 'done', text: said });
    else if (said !== '') this.backend.update(taskId, { type: kind, text: said });
  }

  narrate(id: string, text: string): void { this.touch(); this.narrator.say(id, text); }
  bargeIn(): void { this.interruptions.force(); }
  toolResult(callId: string, output: unknown): void { this.touch(); this.desktop.answer(callId, output); }
  private onSpeechEnd(): void {
    // Late after the key was released, this must not start a floor grace that drops the reply.
    if (!this.micOpen || this.pushToTalk) return;
    if (this.interruptions.end()) this.playback.releaseFloor();
    this.activity.setVadSpeaking(false);
    this.activity.submitIfVoiced(!this.dialFailed && !this.stopped);
  }

  private connect(): Promise<boolean> {
    if (this.session?.state === 'live') return Promise.resolve(true);
    this.connecting ??= this.dial().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private async dial(): Promise<boolean> {
    const generation = this.dialGeneration;
    for (let attempt = 1; attempt <= CONNECT_ATTEMPTS && !this.stopped && generation === this.dialGeneration; attempt += 1) {
      const session = createLiveSession(this.deps);
      const taskVoice = new TaskVoice(session, this.playback);
      const call: LiveCall = new LiveCall(taskVoice, this.backend, undefined, (count) => {
        if (this.call === call) this.activity.setTasks(count);
      });
      const tools = new ToolCalls(delegateVoice(session, this.playback), {
        run: (invocation, signal) => runLiveTool({
          call, isCurrent: () => this.call === call, activity: this.activity, desktop: this.desktop,
          recent: () => this.session?.ledger.recent() ?? [], ...(this.deps.onToolCall ? { onToolCall: this.deps.onToolCall } : {}),
        }, invocation, signal),
        lessonAborted: (callId) => this.deps.onLessonAborted?.(callId),
        lessonStep: (callId, index, title, step) => {
          this.touch();
          this.deps.onLessonStep?.(callId, index, title, step);
        },
      }, this.deps.toolTimeoutMs);
      this.dialing = session;
      try {
        await session.connect({
          onAudio: (pcm) => { if (this.session === session) this.playback.voice(pcm); },
          onError: ({ code }) => { if (this.session !== session) return;
            if (code === 'input_audio_rate_limit_exceeded' || code === 'input_audio_backpressure') this.inputFailed(); else this.activity.turnEnded(); },
          onTranscript: (role, text, start, end) => {
            if (this.stopped || generation !== this.dialGeneration) return;
            if (role === 'user' && this.micOpen && !this.pushToTalk) this.interruptions.hear(text, start, end);
            this.deps.onTranscript?.(role, text);
          },
          onTool: (event) => { if (!this.stopped && generation === this.dialGeneration) { this.touch(); tools.handle(event); } },
          onState: (state) => this.onState(session, state),
        }).finally(() => { if (this.dialing === session) this.dialing = null; });
      } catch {
        tools.cancelAll();
        call.cancelAll();
        await session.close().catch(() => undefined);
        if (this.stopped || generation !== this.dialGeneration) return false;
        if (attempt < CONNECT_ATTEMPTS) await sleep(this.deps.retryDelayMs ?? 400);
        continue;
      }
      if (this.stopped || generation !== this.dialGeneration) {
        tools.cancelAll();
        call.cancelAll();
        await session.close().catch(() => undefined);
        return false;
      }
      this.session = session;
      this.call = call;
      this.taskVoice = taskVoice;
      this.tools = tools;
      this.sessionId = this.deps.newId();
      this.deps.onSessionStarted({ id: this.sessionId, startedAt: Date.now() });
      for (const pcm of this.preBuffer.drain()) {
        if (!this.uplink.send(session, pcm)) return false;
      }
      if (!this.micOpen && this.turnGate.shouldSendTail()
        && !sendSilence(session, this.deps.tailSilenceMs ?? 1500)) { this.inputFailed(); return false; }
      this.touch();
      return true;
    }
    this.preBuffer.clear();
    if (!this.stopped && generation === this.dialGeneration) {
      this.dialFailed = true;
      this.activity.reset();
      this.deps.onUnavailable();
    }
    return false;
  }

  private onState(session: LiveSession, state: LiveState): void {
    if (state !== 'error' || this.session !== session) return;
    void this.hangUp('connection_lost').then(() => {
      if (this.micOpen && !this.stopped) void this.connect();
    });
  }

  private async hangUp(reason: EndReason): Promise<void> {
    this.dialGeneration += 1;
    this.dialFailed = false;
    this.turnGate.reset(); this.interruptions.reset();
    this.activity.reset();
    const session = this.session;
    const call = this.call;
    const sessionId = this.sessionId;
    this.session = null;
    this.call = null;
    this.clearIdle();
    this.tools?.cancelAll();
    this.tools = null;
    this.taskVoice?.clear();
    this.taskVoice = null;
    this.desktop.endAll();
    call?.cancelAll();
    this.narrator.cancel();
    this.playback.silence();
    if (!session || !call) {
      await this.dialing?.close().catch(() => undefined);
      await this.connecting;
      return;
    }
    const diagnostic = this.uplink.finish();
    const { usageSeconds } = await session.close().catch(() => ({ usageSeconds: 0 }));
    this.deps.onDiagnostic?.(diagnostic);
    this.deps.onSessionEnded(sessionId, reason, usageSeconds);
  }

  private onMic(pcm: Buffer): void {
    if (this.micOpen && !this.dialFailed) this.forwardFrames(this.turnGate.push(pcm));
  }

  private forwardFrames(frames: Buffer[]): void {
    if (frames.length === 0) return;
    for (const frame of frames) {
      const level = rms(frame);
      this.activity.observe(level);
      if (this.session?.state === 'live') { if (!this.uplink.send(this.session, frame)) return; }
      else this.preBuffer.push(frame);
    }
    if (this.session?.state !== 'live') void this.connect();
  }

  private inputFailed(): void {
    void this.hangUp('connection_lost');
    this.dialFailed = true;
    this.preBuffer.clear();
    this.deps.onUnavailable();
  }

  private touch(): void {
    this.clearIdle();
    if (!this.session || this.stopped) return;
    this.idleTimer = setTimeout(() => {
      if (this.micOpen || this.playback.speaking || (this.call?.activeCount ?? 0) > 0) this.touch();
      else void this.hangUp('idle');
    }, this.deps.idleMs ?? 45_000);
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}
