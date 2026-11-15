/**
 * GptRealtimeHost - the OpenAI gpt-realtime implementation of RealtimeHost.
 *
 * Feature: 2026-07-27-realtime-voice-host (T7, T9).
 * Decision: planning/decisions/2026-07-27-realtime-voice-host-seam.md.
 *
 * Owns one full-duplex conversation over a WebSocket. Nothing OpenAI-specific
 * leaks past the RealtimeHost seam: the runtime sees tickets, injections, and
 * PCM, never a wire frame. Transport is WebSocket with raw PCM base64-framed in
 * JSON (not WebRTC: exec-audiod already owns AEC and jitter).
 *
 * One dispatch contract: a function call is answered with a ticket via
 * `function_call_output`, and the real result arrives later through `inject`.
 * Nothing here blocks on work.
 */

import {
  type InjectedItem,
  type RealtimeHost,
  type RealtimeHostHandlers,
  type RealtimeHostState,
  type RealtimeToolCall,
  type RealtimeToolName,
  type RealtimeUsage,
  type ToolTicket,
} from '../realtimeHost.js';
import {
  buildSessionUpdate,
  type RealtimeSessionOptions,
} from './sessionConfig.js';
import type { RealtimeSecret } from './credentials.js';
import { wsSocketFactory, type RealtimeSocket, type RealtimeSocketFactory } from './socket.js';

const REALTIME_URL = 'wss://api.openai.com/v1/realtime';
/** Refuse to keep queuing uplink audio once the socket is this far behind: a
 * backpressured realtime socket means the network cannot keep up and silently
 * growing the buffer only adds latency. */
const MAX_UPLINK_BUFFERED_BYTES = 1 << 20; // 1 MiB

export interface GptRealtimeHostOptions extends RealtimeSessionOptions {
  /** Mints/returns the short-lived client secret. Never a long-lived key. */
  getClientSecret(): Promise<RealtimeSecret>;
  /** Receives the provider's expiry after a successful mint. */
  onSecret?(secret: RealtimeSecret): void;
  /** Injected in tests; real `ws` in production. */
  socketFactory?: RealtimeSocketFactory;
}

/** A function call the model emitted, assembled from streamed argument deltas. */
interface PendingCall {
  callId: string;
  name: string;
  args: string;
}

export class GptRealtimeHost implements RealtimeHost {
  state: RealtimeHostState = 'idle';

  private readonly options: GptRealtimeHostOptions;
  private readonly socketFactory: RealtimeSocketFactory;
  private socket: RealtimeSocket | null = null;
  private handlers: RealtimeHostHandlers = {};

  /** Function-call fragments keyed by the provider's call id. */
  private readonly pendingCalls = new Map<string, PendingCall>();
  /** Injections waiting for `response.done` before they take the floor. */
  private readonly deferredInjections: InjectedItem[] = [];
  /** True while the model is producing a response, so `when_free` knows to wait. */
  private responseActive = false;

  constructor(options: GptRealtimeHostOptions) {
    this.options = options;
    this.socketFactory = options.socketFactory ?? wsSocketFactory;
  }

  async connect(handlers: RealtimeHostHandlers): Promise<void> {
    this.handlers = handlers;
    this.setState('connecting');
    const secret = await this.options.getClientSecret();
    this.options.onSecret?.(secret);
    // The minted profile is what the server resolved and allows; it wins over the requested one.
    const profile = { model: secret.model || this.options.model, voice: secret.voice || this.options.voice };
    const url = `${REALTIME_URL}?model=${encodeURIComponent(profile.model)}`;
    const socket = this.socketFactory(url, { Authorization: `Bearer ${secret.value}` });
    this.socket = socket;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      socket.onOpen(() => {
        // The session config is the first frame; the model is not usable until
        // it lands, but OpenAI applies it without an ack, so we go live here.
        this.send(buildSessionUpdate({ ...this.options, ...profile }));
        this.setState('live');
        settled = true;
        resolve();
      });
      socket.onError((err) => {
        this.setState('error');
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      socket.onClose(() => {
        if (this.state !== 'closed') this.setState('closed');
      });
      socket.onMessage((data) => this.onServerFrame(data));
    });
  }

  sendAudio(pcm: Buffer): void {
    if (this.state !== 'live' || !this.socket) return;
    if (this.socket.bufferedAmount > MAX_UPLINK_BUFFERED_BYTES) return; // drop, do not lag
    this.send({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') });
  }

  inject(item: InjectedItem): void {
    if (item.floor === 'silent') return; // UI-only; never reaches the model
    if (item.floor === 'when_free' && this.responseActive) {
      this.deferredInjections.push(item);
      return;
    }
    if (item.floor === 'now' && this.responseActive) {
      // Interrupt the current response so the user hears this immediately.
      this.send({ type: 'response.cancel' });
      this.responseActive = false;
    }
    this.emitItem(item);
  }

  seed(context: string): void {
    if (this.state !== 'live' || !this.socket) return;
    // Add context without a response.create: no model inference, just history.
    this.send({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: context }] },
    });
  }

  cancelResponse(): void {
    if (this.state !== 'live' || !this.socket || !this.responseActive) return;
    // Barge-in: stop the model speaking. The work it may have started is
    // untouched; only the speech is cancelled.
    this.send({ type: 'response.cancel' });
    this.responseActive = false;
    // A cancelled response is not guaranteed to produce response.done. Do not
    // strand updates that were waiting for the conversational floor.
    this.flushDeferred();
  }

  async close(): Promise<void> {
    this.socket?.close();
    this.socket = null;
    this.setState('closed');
  }

  // --- wire handling --------------------------------------------------------

  private onServerFrame(data: string): void {
    let frame: any;
    try {
      frame = JSON.parse(data);
    } catch {
      return; // a malformed frame is not worth crashing the conversation over
    }
    switch (frame.type as string) {
      case 'response.created':
        this.responseActive = true;
        return;
      case 'response.output_audio.delta':
      case 'response.audio.delta': {
        const b64 = frame.delta as string | undefined;
        if (b64) this.handlers.onAudio?.(Buffer.from(b64, 'base64'));
        return;
      }
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
        if (typeof frame.delta === 'string')
          this.handlers.onTranscript?.('assistant', frame.delta, false);
        return;
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        if (typeof frame.transcript === 'string')
          this.handlers.onTranscript?.('assistant', frame.transcript, true);
        return;
      case 'conversation.item.input_audio_transcription.completed':
        if (typeof frame.transcript === 'string')
          this.handlers.onTranscript?.('user', frame.transcript, true);
        return;
      case 'response.function_call_arguments.delta':
        this.accumulateCall(frame);
        return;
      case 'response.function_call_arguments.done':
        void this.dispatchCall(frame);
        return;
      case 'response.done':
        this.responseActive = false;
        this.reportUsage(frame);
        this.flushDeferred();
        return;
      case 'error':
        // Provider request errors (for example cancelling while idle) are not
        // socket failures. Keep the connected session live and release queued
        // updates; only transport close/error triggers session rollover.
        this.responseActive = false;
        this.flushDeferred();
        return;
      default:
        return;
    }
  }

  private reportUsage(frame: any): void {
    const response = frame.response;
    const requestId = typeof response?.id === 'string' ? response.id : '';
    const usage = response?.usage;
    if (!requestId || !usage || typeof usage !== 'object') return;
    const number = (value: unknown): number =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
    const inputDetails = usage.input_token_details ?? {};
    const outputDetails = usage.output_token_details ?? {};
    const reported: RealtimeUsage = {
      requestId,
      inputTokens: number(usage.input_tokens),
      outputTokens: number(usage.output_tokens),
      cachedReadTokens: number(inputDetails.cached_tokens),
      audioInputTokens: number(inputDetails.audio_tokens),
      audioOutputTokens: number(outputDetails.audio_tokens),
      totalTokens: number(usage.total_tokens),
    };
    this.handlers.onUsage?.(reported);
  }

  private accumulateCall(frame: any): void {
    const callId = String(frame.call_id ?? frame.item_id ?? '');
    if (!callId) return;
    const existing = this.pendingCalls.get(callId);
    if (existing) existing.args += String(frame.delta ?? '');
    else
      this.pendingCalls.set(callId, {
        callId,
        name: String(frame.name ?? ''),
        args: String(frame.delta ?? ''),
      });
  }

  private async dispatchCall(frame: any): Promise<void> {
    const callId = String(frame.call_id ?? frame.item_id ?? '');
    const pending = this.pendingCalls.get(callId);
    this.pendingCalls.delete(callId);
    const name = (pending?.name || String(frame.name ?? '')) as RealtimeToolName;
    const rawArgs = pending?.args || String(frame.arguments ?? '');

    let args: unknown;
    try {
      args = rawArgs ? JSON.parse(rawArgs) : {};
    } catch {
      args = {};
    }

    const call = { name, callId, args } as RealtimeToolCall;
    let ticket: ToolTicket;
    try {
      ticket = (await this.handlers.onToolCall?.(call)) ?? { callId, accepted: false, reason: 'no handler' };
    } catch (err) {
      ticket = { callId, accepted: false, reason: err instanceof Error ? err.message : 'tool failed' };
    }

    // Answer the call with the ticket, never the work result. This unblocks the
    // model's turn; the real result arrives later via inject().
    this.send({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(ticketPayload(ticket)),
      },
    });
    this.send({ type: 'response.create' });
  }

  private emitItem(item: InjectedItem): void {
    // A server-originated item is a system message the model then speaks about.
    this.send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'system',
        content: [{ type: 'input_text', text: item.text }],
      },
    });
    this.send({ type: 'response.create' });
    this.responseActive = true;
  }

  private flushDeferred(): void {
    if (this.deferredInjections.length === 0) return;
    // Coalesce every waiting completion into one turn so the model speaks a
    // single summary rather than a stutter of "done, done, done".
    const merged = this.deferredInjections.map((i) => i.text).join('\n');
    this.deferredInjections.length = 0;
    this.emitItem({ text: merged, floor: 'when_free' });
  }

  private send(frame: unknown): void {
    this.socket?.send(JSON.stringify(frame));
  }

  private setState(state: RealtimeHostState): void {
    this.state = state;
    this.handlers.onStateChange?.(state);
  }
}

/** The JSON the model receives as a tool's output: a compact ticket. */
function ticketPayload(ticket: ToolTicket): Record<string, unknown> {
  const payload: Record<string, unknown> = { accepted: ticket.accepted };
  if (ticket.taskId) payload.task_id = ticket.taskId;
  if (ticket.reason) payload.reason = ticket.reason;
  return payload;
}
