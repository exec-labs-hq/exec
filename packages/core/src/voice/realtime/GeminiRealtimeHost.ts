/**
 * GeminiRealtimeHost - Gemini 3.8 Live implementation of `RealtimeHost` over `/v1/voice/live`.
 */

import { DEFAULT_VOICE, normalizeLegacyVoice } from '../characters.js';
import type { LiveToolSpec } from '../live/protocol.js';
import { normalizeVoiceModel } from '../provider.js';
import type { InjectedItem, RealtimeHost, RealtimeHostHandlers, RealtimeHostState, ToolTicket } from '../realtimeHost.js';
import {
  audioDurationUsage, buildGeminiHostStartFrame, DEFAULT_REALTIME_HOST_TOOLS, evaluateRealtimeToolCall, parseRealtimeToolFrame,
} from './realtimeHostTools.js';
import { wsSocketFactory, type RealtimeSocket, type RealtimeSocketFactory } from './socket.js';

const MAX_UPLINK_BUFFERED_BYTES = 1 << 20; // 1 MiB
/** Flushes segmented dictation audio (`ship_all: false`) when a substrate omits `onSpeechEnd`. */
const IDLE_AUDIO_TURN_END_MS = 600;

export interface GeminiRealtimeHostOptions {
  url: string;
  authorization(): Promise<string | { token: string; generation?: number }>;
  model?: string;
  voice?: string;
  instructions: string;
  tools?: ReadonlyArray<LiveToolSpec>;
  /** When false (dictation mode), assistant audio is discarded so only transcripts emit. */
  deliverAudio?: boolean;
  onAuthenticated?(meta: { authGeneration?: number; model: string; voice: string }): void;
  socketFactory?: RealtimeSocketFactory;
}

export class GeminiRealtimeHost implements RealtimeHost {
  state: RealtimeHostState = 'idle';

  private readonly options: GeminiRealtimeHostOptions;
  private readonly socketFactory: RealtimeSocketFactory;
  private socket: RealtimeSocket | null = null;
  private handlers: RealtimeHostHandlers = {};
  private readonly deferredInjections: InjectedItem[] = [];
  private responseActive = false;
  private closeRequested = false;
  private streamMuted = false;
  private hasUnendedAudio = false;
  private idleTurnTimer: NodeJS.Timeout | null = null;
  private userTranscript = '';
  private assistantTranscript = '';
  private latestUsageSeconds = 0;
  private reportedUsageSeconds = 0;
  private eventSeq = 0;
  private pendingToolCalls = 0;
  private toolReplyPending = false;

  constructor(options: GeminiRealtimeHostOptions) {
    this.options = options;
    this.socketFactory = options.socketFactory ?? wsSocketFactory;
  }

  async connect(handlers: RealtimeHostHandlers): Promise<void> {
    this.handlers = handlers;
    this.closeRequested = false;
    this.setState('connecting');
    const credential = await this.options.authorization();
    const token = typeof credential === 'string' ? credential : credential.token;
    const authGeneration = typeof credential === 'string' ? undefined : credential.generation;
    const model = normalizeVoiceModel(this.options.model);
    const voice = normalizeLegacyVoice(this.options.voice?.trim() || DEFAULT_VOICE);
    this.options.onAuthenticated?.({ authGeneration, model, voice });
    if (this.closeRequested) { this.setState('closed'); return; }

    const socket = this.socketFactory(this.options.url, { Authorization: `Bearer ${token}` });
    this.socket = socket;
    const tools = this.options.tools ?? (handlers.onToolCall ? DEFAULT_REALTIME_HOST_TOOLS : []);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.clearIdleTurnTimer();
        this.setState('error');
        socket.close();
        reject(new Error('The voice service took too long to start.'));
      }, 10_000);
      timer.unref?.();
      socket.onOpen(() => {
        clearTimeout(timer);
        if (this.closeRequested) { socket.close(); settled = true; resolve(); return; }
        this.setState('live');
        this.send(buildGeminiHostStartFrame(model, voice, this.options.instructions, tools));
        settled = true;
        resolve();
      });
      socket.onError((err) => {
        clearTimeout(timer);
        this.clearIdleTurnTimer();
        this.setState('error');
        if (!settled) { settled = true; reject(err); }
      });
      socket.onClose(() => {
        clearTimeout(timer);
        this.clearIdleTurnTimer();
        this.flushTranscripts();
        this.flushUsage();
        if (!settled && !this.closeRequested) {
          settled = true; this.setState('error'); reject(new Error('The voice service closed before it started.')); return;
        }
        if (this.state !== 'closed' && this.state !== 'error') this.setState('closed');
        if (!settled) { settled = true; resolve(); }
      });
      socket.onMessage((data) => this.onServerFrame(data));
    });
  }

  sendAudio(pcm: Buffer): void {
    if (this.state !== 'live' || !this.socket || pcm.length === 0) return;
    if (this.socket.bufferedAmount > MAX_UPLINK_BUFFERED_BYTES) return;
    if (this.streamMuted) { this.streamMuted = false; this.send({ type: 'session.input_audio.unmute' }); }
    if (!this.hasUnendedAudio) { this.hasUnendedAudio = true; this.send({ type: 'session.input_audio.speech_started' }); }
    this.send({ type: 'session.input_audio.append', audio: pcm.toString('base64') });
    this.armIdleTurnTimer();
  }

  endAudioTurn(): void {
    this.clearIdleTurnTimer();
    if (this.state !== 'live' || !this.socket || !this.hasUnendedAudio) return;
    this.hasUnendedAudio = false;
    this.streamMuted = true;
    this.send({ type: 'session.input_audio.speech_stopped' });
    this.send({ type: 'session.input_audio.mute' });
  }

  inject(item: InjectedItem): void {
    if (item.floor === 'silent' || this.state !== 'live' || !this.socket) return;
    if (item.floor === 'when_free' && this.responseActive) { this.deferredInjections.push(item); return; }
    if (item.floor === 'now' && this.responseActive) { this.send({ type: 'session.input_audio.speech_started' }); this.responseActive = false; }
    this.emitInjection(item);
  }

  seed(context: string): void {
    if (this.state !== 'live' || !this.socket || !context.trim()) return;
    this.send({ type: 'session.instructions.append', event_id: this.nextEventId('seed'), content: context });
  }

  cancelResponse(): void {
    if (this.state !== 'live' || !this.socket || !this.responseActive) return;
    this.flushUserTranscript();
    if (this.streamMuted) { this.streamMuted = false; this.send({ type: 'session.input_audio.unmute' }); }
    this.send({ type: 'session.input_audio.speech_started' });
    this.responseActive = false;
    this.flushDeferred();
  }

  async close(): Promise<void> {
    this.closeRequested = true;
    this.clearIdleTurnTimer();
    this.flushTranscripts();
    this.flushUsage();
    if (this.socket) { this.send({ type: 'session.close' }); this.socket.close(); this.socket = null; }
    this.setState('closed');
  }

  private onServerFrame(data: string): void {
    let frame: Record<string, unknown>;
    try { frame = JSON.parse(data) as Record<string, unknown>; } catch { return; }
    switch (frame.type) {
      case 'session.input_transcript.delta': {
        const delta = typeof frame.delta === 'string' ? frame.delta : '';
        if (delta) { this.userTranscript += delta; this.handlers.onTranscript?.('user', delta, false); }
        break;
      }
      case 'session.output_audio.delta':
        this.responseActive = true;
        if (this.options.deliverAudio !== false && typeof frame.delta === 'string' && frame.delta) {
          this.handlers.onAudio?.(Buffer.from(frame.delta, 'base64'));
        }
        break;
      case 'session.output_transcript.delta': {
        this.responseActive = true;
        const delta = typeof frame.delta === 'string' ? frame.delta : '';
        if (delta) { this.assistantTranscript += delta; this.handlers.onTranscript?.('assistant', delta, false); }
        break;
      }
      case 'session.interrupted':
        this.flushTranscripts(); this.responseActive = false; this.flushDeferred();
        break;
      case 'response.event':
      case 'response.output_item.done': {
        const parsed = parseRealtimeToolFrame(frame);
        if (parsed?.kind === 'function_call') {
          this.flushUserTranscript();
          this.pendingToolCalls += 1;
          if (parsed.immediateReply) this.toolReplyPending = true;
          void this.dispatchToolCall(parsed.callId, parsed.name, parsed.rawArgs);
        } else if (parsed?.kind === 'batch_completed') {
          this.toolReplyPending = true;
          if (this.pendingToolCalls === 0) { this.toolReplyPending = false; this.send({ type: 'response.create' }); }
        }
        break;
      }
      case 'session.usage.updated':
        this.flushTranscripts(); this.recordUsageSeconds(frame.usage); this.responseActive = false; this.flushDeferred();
        break;
      case 'session.closed':
        this.flushTranscripts(); this.recordUsageSeconds(frame.usage); this.flushUsage();
        break;
      case 'error': {
        const code = (frame.error as { code?: unknown } | undefined)?.code;
        if (code === 'invalid_start' || code === 'live_unavailable' || code === 'provider_error') { this.setState('error'); return; }
        this.responseActive = false; this.flushDeferred();
        break;
      }
    }
  }

  private async dispatchToolCall(callId: string, name: string, rawArgs: string): Promise<void> {
    try {
      const ticket: ToolTicket = await evaluateRealtimeToolCall(callId, name, rawArgs, this.handlers.onToolCall);
      this.send({ type: 'response.item.create', item: { type: 'function_call_output', call_id: ticket.callId, output: JSON.stringify(ticket) } });
    } finally {
      this.pendingToolCalls -= 1;
      if (this.pendingToolCalls === 0 && this.toolReplyPending) { this.toolReplyPending = false; this.send({ type: 'response.create' }); }
    }
  }

  private emitInjection(item: InjectedItem): void {
    this.send({
      type: 'session.commentary.append',
      event_id: this.nextEventId('inject'),
      content: item.text,
      ...(item.callId || item.taskId ? { result: true } : {}),
    });
  }

  private flushDeferred(): void {
    while (this.deferredInjections.length > 0 && !this.responseActive) {
      this.emitInjection(this.deferredInjections.shift()!);
    }
  }

  private flushUserTranscript(): void {
    const text = this.userTranscript.trim();
    this.userTranscript = '';
    if (text) this.handlers.onTranscript?.('user', text, true);
  }

  private flushTranscripts(): void {
    this.flushUserTranscript();
    const text = this.assistantTranscript.trim();
    this.assistantTranscript = '';
    if (text) this.handlers.onTranscript?.('assistant', text, true);
  }

  private recordUsageSeconds(usage: unknown): void {
    const seconds = (usage as { seconds?: unknown } | undefined)?.seconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > this.latestUsageSeconds) {
      this.latestUsageSeconds = seconds;
    }
  }

  private flushUsage(): void {
    const delta = this.latestUsageSeconds - this.reportedUsageSeconds;
    if (delta <= 0) return;
    this.reportedUsageSeconds = this.latestUsageSeconds;
    this.handlers.onUsage?.(audioDurationUsage(delta));
  }

  private armIdleTurnTimer(): void {
    if (this.options.deliverAudio !== false) return;
    this.clearIdleTurnTimer();
    this.idleTurnTimer = setTimeout(() => { this.idleTurnTimer = null; this.endAudioTurn(); }, IDLE_AUDIO_TURN_END_MS);
    this.idleTurnTimer.unref?.();
  }

  private clearIdleTurnTimer(): void {
    clearTimeout(this.idleTurnTimer ?? undefined);
    this.idleTurnTimer = null;
  }

  private nextEventId(prefix: string): string {
    return `${prefix}_${++this.eventSeq}`;
  }

  private send(frame: unknown): void {
    if (this.socket && this.state === 'live') this.socket.send(JSON.stringify(frame));
  }

  private setState(next: RealtimeHostState): void {
    if (this.state === next) return;
    this.state = next;
    this.handlers.onStateChange?.(next);
  }
}
