import { DesktopTools } from './DesktopTools.js';
import { createLiveSession } from './createLiveSession.js';
import { delegateVoice } from './delegateVoice.js';
import { rms } from './level.js';
import { sendSilence, sleep } from './liveUtil.js';
import { IdleTimer } from './IdleTimer.js';
import { LiveCall } from './LiveCall.js';
import type { LiveSession, LiveState } from './LiveSession.js';
import { LiveUplink } from './LiveUplink.js';
import { Narrator } from './Narrator.js';
import { FLOOR_GRACE_MS, Playback } from './Playback.js';
import { PreBuffer } from './PreBuffer.js';
import { PttReplyStage } from './PttReplyStage.js';
import { RemoteBackend } from './RemoteBackend.js';
import { runLiveTool } from './runLiveTool.js';
import { SpeakerEchoGate } from './SpeakerEchoGate.js';
import { TaskVoice } from './TaskVoice.js';
import { TurnActivity } from './TurnActivity.js';
import { ToolCalls } from './ToolCalls.js';
import { TranscriptInterruption } from './TranscriptInterruption.js';
import type { EndReason, LiveVoiceInputDeps, UpdateKind } from './voiceInputTypes.js';
import { spokenText } from './spoken.js';
import { classifyVoiceFailure, VOICE_DROPPED_MESSAGE } from './voiceErrorCopy.js';

export type { EndReason, LiveVoiceInputDeps, UpdateKind } from './voiceInputTypes.js';
const CONNECT_ATTEMPTS = 2;
const DEFAULT_TAIL_SILENCE_MS = 300;
export class LiveVoiceInput {
  private session: LiveSession | null = null;
  private call: LiveCall | null = null;
  private sessionId = '';
  private connecting: Promise<boolean> | null = null;
  private dialing: LiveSession | null = null;
  private dialGeneration = 0; private dialFailed = false; private connectedAt = 0; private rapidDrops = 0;
  private micOpen = false;
  private pushToTalk = false;
  private stopped = false;
  private tools: ToolCalls | null = null;
  private taskVoice: TaskVoice | null = null;
  private readonly desktop = new DesktopTools();
  private readonly preBuffer: PreBuffer;
  private readonly activity: TurnActivity;
  private readonly uplink = new LiveUplink(() => this.inputFailed());
  private readonly idle = new IdleTimer(() => this.deps.idleMs ?? 45_000, () => void this.hangUp('idle'),
    () => this.micOpen || this.playback.speaking || (this.call?.activeCount ?? 0) > 0);
  private readonly playback: Playback;
  private readonly backend: RemoteBackend;
  private readonly narrator: Narrator;
  private readonly pttStage = new PttReplyStage();
  private readonly echoGate = new SpeakerEchoGate();
  private replyStartedAtInputMs: number | null = null;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly interruptions = new TranscriptInterruption(() => {
    this.pttStage.reset();
    if (this.micOpen && !this.pushToTalk) this.playback.takeFloor(); else this.playback.interrupt();
    this.activity.turnEnded();
  });
  constructor(private readonly deps: LiveVoiceInputDeps) {
    this.preBuffer = new PreBuffer(deps.preBufferMs);
    this.activity = new TurnActivity((thinking) => deps.onThinking?.(thinking), deps.thinkingTimeoutMs, () => deps.onAwaitingReply?.(), deps.awaitingCueMs, (talking) => this.onPersonTalking(talking));
    this.narrator = new Narrator({
      ask: (text, refused) => {
        if (this.session?.state !== 'live') return false;
        const reserved = this.playback.expectVoice();
        return this.session.requestNarration(text, () => { this.playback.abandonExpected(reserved); refused(); });
      },
      onPhase: (id, phase) => deps.onNarration?.(id, phase),
      isSpeaking: () => !this.playback.open || this.activity.talking || this.playback.speaking || this.playback.pending || this.playback.responding,
    });
    this.playback = new Playback({
      substrate: deps.substrate,
      onSpeaking: (speaking) => {
        this.activity.setAudible(speaking); this.echoGate.observeSpeaker(speaking || this.playback.pending);
        if (!speaking && !this.playback.pending) this.replyStartedAtInputMs = null;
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
        if (!this.micOpen) return;
        if (!this.pushToTalk && (this.playback.speaking || this.playback.pending || this.playback.responding || this.playback.silenced)) {
          this.interruptions.begin(Math.max(this.session?.lastInputEndMs ?? 0, this.replyStartedAtInputMs ?? 0));
        }
        if (this.deps.substrate.onSpeechEnd) {
          this.activity.setVadSpeaking(true);
          if (!this.pushToTalk && this.session?.state === 'live') this.shipFrames(this.session, this.echoGate.flush());
        }
      }),
    );
    const onSpeechEnd = this.deps.substrate.onSpeechEnd?.(() => this.onSpeechEnd());
    if (onSpeechEnd) this.unsubscribers.push(onSpeechEnd);
  }
  async stop(): Promise<void> { this.stopped = true; for (const u of this.unsubscribers.splice(0)) u(); await this.hangUp('stopped'); }
  async endCall(): Promise<void> { this.preBuffer.clear(); await this.hangUp('stopped'); }

  micOpened(pushToTalk = true): void {
    // A held turn that locks hands-free keeps the open microphone and submits any voiced pause.
    const locking = this.micOpen && this.pushToTalk && !pushToTalk;
    this.interruptions.reset(); if (!locking) this.echoGate.reset();
    this.micOpen = true;
    this.pushToTalk = pushToTalk;
    this.dialFailed = false; this.rapidDrops = 0;
    this.idle.clear();
    // Unmuted first: opening the turn can report speech, and the API ignores speech while muted.
    this.session?.unmute();
    if (locking) { this.playback.releaseFloor(); this.activity.lockHandsFree(!this.stopped); this.flushPttStage(); this.taskVoice?.release(); }
    else { this.preBuffer.clearImage(); this.pttStage.reset(); this.activity.openTurn(pushToTalk); }
    if (pushToTalk && (this.playback.speaking || this.playback.pending || this.playback.responding || this.playback.silenced)) { this.playback.interrupt(); this.activity.turnEnded(); }
    void this.connect();
  }

  micClosed(): void {
    this.interruptions.reset(); this.echoGate.reset();
    this.micOpen = false;
    this.pushToTalk = false;
    this.activity.closeTurn(!this.dialFailed && !this.stopped);
    this.playback.releaseFloor();
    this.flushPttStage();
    if (this.session?.state === 'live') {
      if (!sendSilence(this.session, this.deps.tailSilenceMs ?? DEFAULT_TAIL_SILENCE_MS)) { this.inputFailed(); return; }
      this.session.mute();
    }
    this.taskVoice?.release();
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
  toolResult(callId: string, output: unknown): void { this.touch(); this.desktop.answer(callId, output); }
  screenImage(base64Jpeg: string): void { this.touch(); if (this.session?.state === 'live') this.session.sendImage(base64Jpeg); else if ((this.micOpen || this.connecting !== null) && !this.dialFailed && !this.stopped) this.preBuffer.setImage(base64Jpeg); }
  stopSpeaking(): void { this.pttStage.reset(); const requested = this.narrator.cancel(); this.playback.hush(requested); }
  bargeIn(): void { this.pttStage.reset(); this.interruptions.force(); }
  private flushPttStage(): void {
    const staged = this.pttStage.flush();
    if (staged.length > 0) { this.replyStartedAtInputMs = this.uplink.capturedEndMs; this.activity.replyArriving(); }
    for (const pcm of staged) this.playback.voice(pcm);
  }
  private onSpeechEnd(): void {
    // Late after the key was released, this must not start a floor grace that drops the reply.
    if (this.micOpen) this.activity.setVadSpeaking(false);
    if (!this.micOpen) return;
    const released = this.interruptions.end();
    if (!this.pushToTalk && released) this.playback.releaseFloor();
    if (!this.pushToTalk) this.activity.submitIfVoiced(!this.dialFailed && !this.stopped);
  }

  private connect(): Promise<boolean> {
    if (this.session?.state === 'live') return Promise.resolve(true);
    this.connecting ??= this.dial().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private async dial(): Promise<boolean> {
    const generation = this.dialGeneration;
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= CONNECT_ATTEMPTS && !this.stopped && generation === this.dialGeneration; attempt += 1) {
      const session = createLiveSession(this.deps);
      const taskVoice = new TaskVoice(session, this.playback, () => this.activity.talking, (reason) => this.deps.onDiagnostic?.(`a spoken update was not delivered (${reason})`));
      const call: LiveCall = new LiveCall(taskVoice, this.backend, undefined, (count) => {
        if (this.call === call) this.activity.setTasks(count);
      });
      const tools = new ToolCalls(delegateVoice(session, this.playback), {
        run: (invocation, signal) => runLiveTool({
          call, isCurrent: () => this.call === call, activity: this.activity, desktop: this.desktop,
          recent: () => this.session?.ledger.recent() ?? [], ...(this.deps.onToolCall ? { onToolCall: this.deps.onToolCall } : {}),
        }, invocation, signal),
      }, this.deps.toolTimeoutMs);
      this.dialing = session;
      try {
        await session.connect({
          onAudio: (pcm) => this.onSessionAudio(session, pcm),
          onInterrupted: () => { if (this.session === session) {
            this.pttStage.reset(); this.narrator.interrupted(); this.playback.silence(); this.activity.turnEnded();
          } },
          onError: ({ code }) => { if (this.session !== session) return;
            if (code === 'input_audio_rate_limit_exceeded' || code === 'input_audio_backpressure') this.inputFailed(); else this.activity.turnEnded(); },
          onTranscript: (role, text, start, end) => {
            if (this.stopped || generation !== this.dialGeneration) return;
            if (role === 'user' && this.micOpen) {
              if (this.pushToTalk) this.pttStage.hearUserTranscript(text, end, performance.now(), this.deps.floorGraceMs ?? FLOOR_GRACE_MS);
              else this.interruptions.hear(text, start, end);
            } else if (role === 'assistant') this.narrator.heard(text, start);
            this.deps.onTranscript?.(role, text);
          },
          onTool: (event) => { if (!this.stopped && generation === this.dialGeneration) { this.touch(); tools.handle(event); } },
          onState: (state) => this.onState(session, state),
        }).finally(() => { if (this.dialing === session) this.dialing = null; });
      } catch (err) {
        lastError = err;
        tools.cancelAll(); call.cancelAll(); await session.close().catch(() => undefined);
        if (this.stopped || generation !== this.dialGeneration) return false;
        if (attempt < CONNECT_ATTEMPTS) await sleep(this.deps.retryDelayMs ?? 400);
        continue;
      }
      if (this.stopped || generation !== this.dialGeneration) {
        tools.cancelAll(); call.cancelAll(); await session.close().catch(() => undefined); return false;
      }
      this.session = session; this.call = call; this.taskVoice = taskVoice; this.tools = tools;
      this.sessionId = this.deps.newId(); this.connectedAt = Date.now();
      this.deps.onSessionStarted({ id: this.sessionId, startedAt: Date.now() });
      if (this.activity.talking) session.userSpeech(true);
      for (const pcm of this.preBuffer.drain()) { if (!this.uplink.send(session, pcm)) return false; }
      const pendingImage = this.preBuffer.drainImage();
      if (pendingImage !== null) session.sendImage(pendingImage);
      if (!this.micOpen) {
        if (!sendSilence(session, this.deps.tailSilenceMs ?? DEFAULT_TAIL_SILENCE_MS)) { this.inputFailed(); return false; }
        session.mute();
      }
      this.touch();
      return true;
    }
    this.preBuffer.clear();
    if (!this.stopped && generation === this.dialGeneration) {
      this.dialFailed = true; this.activity.reset(); this.deps.onUnavailable(classifyVoiceFailure(lastError));
    }
    return false;
  }

  /** The person took or gave up the floor: tell the API, and let what waited for them go. */
  private onPersonTalking(talking: boolean): void {
    this.session?.userSpeech(talking);
    if (!talking && !this.stopped) { this.taskVoice?.release(); this.narrator.floorReleased(); }
  }

  private onState(session: LiveSession, state: LiveState): void {
    if (state !== 'error' || this.session !== session) return;
    this.rapidDrops = Date.now() - this.connectedAt < 2_000 ? this.rapidDrops + 1 : 1;
    const reopen = this.micOpen && !this.stopped && this.rapidDrops < 2;
    void this.hangUp('connection_lost').then(() => {
      if (this.stopped) return;
      if (reopen) void this.connect(); else { this.dialFailed = true; this.deps.onUnavailable(VOICE_DROPPED_MESSAGE); }
    });
  }

  private async hangUp(reason: EndReason): Promise<void> {
    this.dialGeneration += 1; this.dialFailed = false;
    this.preBuffer.clearImage(); this.pttStage.reset(); this.echoGate.reset();
    this.replyStartedAtInputMs = null; this.interruptions.reset(); this.activity.reset();
    const session = this.session; const call = this.call; const sessionId = this.sessionId;
    this.session = null; this.call = null; this.idle.clear();
    this.tools?.cancelAll(); this.tools = null; this.taskVoice?.clear(); this.taskVoice = null;
    this.desktop.endAll(); call?.cancelAll(); this.narrator.cancel(); this.playback.silence();
    if (!session || !call) { await this.dialing?.close().catch(() => undefined); await this.connecting; return; }
    const diagnostic = this.uplink.finish();
    const { usageSeconds } = await session.close().catch(() => ({ usageSeconds: 0 }));
    this.deps.onDiagnostic?.(diagnostic);
    this.deps.onSessionEnded(sessionId, reason, usageSeconds);
  }

  private onSessionAudio(session: LiveSession, pcm: Buffer): void {
    if (this.session !== session) return;
    if (this.micOpen && this.pushToTalk) {
      if (this.playback.open) this.pttStage.push(pcm, session.sentAudioMs, performance.now());
      return;
    }
    if (rms(pcm) >= 300) {
      this.activity.replyArriving();
      if (!this.playback.speaking && !this.playback.pending) this.replyStartedAtInputMs = this.uplink.capturedEndMs;
    }
    this.playback.voice(pcm);
  }
  private onMic(pcm: Buffer): void {
    if (!this.micOpen || this.dialFailed || pcm.length === 0) return;
    const frames = this.echoGate.filter(pcm, {
      pushToTalk: this.pushToTalk, speakerActive: this.playback.speaking || this.playback.pending,
      vadTalking: this.activity.talking, hasVad: Boolean(this.deps.substrate.onSpeechEnd),
    });
    if (this.session?.state === 'live') this.shipFrames(this.session, frames);
    else { for (const f of frames) { this.activity.observe(rms(f)); this.preBuffer.push(f); } void this.connect(); }
  }
  private shipFrames(session: LiveSession, frames: readonly Buffer[]): void {
    for (const f of frames) { this.activity.observe(rms(f)); if (!this.uplink.send(session, f)) return; }
  }

  private inputFailed(): void {
    void this.hangUp('connection_lost');
    this.dialFailed = true; this.preBuffer.clear(); this.deps.onUnavailable(VOICE_DROPPED_MESSAGE);
  }

  private touch(): void { this.idle.touch(this.session !== null && !this.stopped); }
}
