/** One injected voice socket: PCM uplink, provider events and bounded close. */

import { wsSocketFactory, type RealtimeSocket } from '../realtime/socket.js';
import { TranscriptLedger } from './ledger.js';
import { CommentaryLane } from './CommentaryLane.js';
import { settleDelegation } from './DelegationSettle.js';
import { SpeechSignal } from './SpeechSignal.js';
import { InputAudioPacer } from './InputAudioPacer.js';
import type { CommentaryOutcome, LiveHandlers, LiveSessionOptions, LiveState } from './sessionTypes.js';
import {
  appendFrame, chunkForAppend, controlFrame, imageFrame, LIVE_BYTES_PER_MS, LIVE_MODEL, parseLiveEvent,
  responseCreateFrame, startFrame, toolOutputFrame, type AppendKind,
} from './protocol.js';

export type { CommentaryOutcome, Delegation, LiveHandlers, LiveSessionOptions, LiveState } from './sessionTypes.js';

/** Legacy opt-in smoke-test endpoint. Never a default destination for desktop credentials. */
export const LIVE_SERVICE_URL = 'wss://api.openai.com/v1/live/sessions';
/** How long to wait for the final usage report before closing anyway. */
const CLOSE_GRACE_MS = 3_000;
/** The last words are still being transcribed when a delegation arrives; wait for them. */
const SETTLE_MS = 350;
const MAX_SETTLE_MS = 1_500;

export class LiveSession {
  state: LiveState = 'idle';
  readonly ledger = new TranscriptLedger();

  private socket: RealtimeSocket | null = null;
  private handlers: LiveHandlers = {};
  private nextEventId = 0;
  private usageSeconds = 0;
  private inputEndMs: number | null = null;
  private closedWaiter: (() => void) | null = null;
  private inputMuted = false;
  private sentAudioBytes = 0;
  private readonly speech = new SpeechSignal((frame) => this.input.control(frame));
  private readonly commentary = new CommentaryLane({
    isLive: () => this.state === 'live' && this.socket !== null,
    send: (frame) => this.socket?.send(frame),
    nextEventId: () => `exec_${this.nextEventId++}`,
  });
  /** Why the service refused to start, kept so `connect` can reject with the real reason. */
  private startError: Error | null = null;
  private terminal = false;
  private cancelConnect: (() => void) | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly input = new InputAudioPacer(() => this.socket, error => this.handlers.onError?.(error));

  constructor(private readonly options: LiveSessionOptions) {}

  /** Open the session. Resolves once the service says it started, rejects if it cannot. */
  async connect(handlers: LiveHandlers): Promise<void> {
    if (this.terminal) throw new Error('The voice connection was cancelled.');
    this.handlers = handlers;
    this.setState('connecting');
    if (!this.options.url) { this.setState('error'); throw new Error('Voice connection is not configured.'); }
    let credential: string;
    try {
      credential = await this.options.authorization();
    } catch (error) {
      if (!this.terminal) this.setState('error');
      throw error;
    }
    if (this.terminal) throw new Error('The voice connection was cancelled.');
    const socket = (this.options.socketFactory ?? wsSocketFactory)(this.options.url, {
      Authorization: `Bearer ${credential}`,
    });
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        this.cancelConnect = null;
        clearTimeout(timer);
        this.setState('error');
        reject(error);
      };
      const timer = setTimeout(() => {
        fail(new Error('The voice service took too long to start.'));
        socket.close();
      }, this.options.connectTimeoutMs ?? 10_000);
      this.cancelConnect = () => fail(new Error('The voice connection was cancelled.'));
      socket.onOpen(() => {
        if (settled || this.terminal || this.socket !== socket) return;
        socket.send(startFrame({
          model: this.options.model ?? LIVE_MODEL,
          instructions: this.options.instructions,
          voice: this.options.voice,
          acknowledgementDelayMs: this.options.acknowledgementDelayMs ?? 800,
          ...(this.options.tools ? { tools: this.options.tools } : {}),
        }));
      });
      socket.onError((error) => fail(error));
      socket.onClose(() => {
        if (!settled) fail(new Error('The voice service closed before it started.'));
        else this.onSocketClosed();
      });
      socket.onMessage((data) => {
        if (this.socket !== socket || this.state === 'closed' || this.state === 'error') return;
        const started = this.onFrame(data);
        if (started && !settled) {
          settled = true;
          this.cancelConnect = null;
          clearTimeout(timer);
          this.setState('live');
          resolve();
        } else if (!settled && this.startError) {
          fail(this.startError);
        }
      });
    });
  }

  /** Latest user transcript end the service sent, on its own timeline (finite, forward ranges only); null until one. */
  get lastInputEndMs(): number | null { return this.inputEndMs; }
  get sentAudioMs(): number { return this.sentAudioBytes / LIVE_BYTES_PER_MS; }

  sendAudio(pcm: Buffer): boolean {
    if (this.state !== 'live' || !this.input.push(pcm)) return false;
    this.sentAudioBytes += pcm.length;
    return true;
  }

  mute(): void {
    if (this.inputMuted || this.state !== 'live' || !this.socket) return;
    this.inputMuted = true;
    this.sendInOrder(controlFrame('session.input_audio.mute'));
  }

  unmute(): void {
    if (!this.inputMuted || this.state !== 'live' || !this.socket) return;
    this.inputMuted = false;
    this.sendInOrder(controlFrame('session.input_audio.unmute'));
  }

  /** The person started or stopped speaking, as the client's detector hears it. Sent in order with the audio. */
  userSpeech(speaking: boolean): void {
    if (this.state === 'live' && this.socket) this.speech.set(speaking);
  }

  /** Tell the voice about a delegation, or the whole session (`null`): `thinking` is background and
   * `instructions` steers it. Long text is split so nothing is refused. Spoken updates use `speak`. */
  append(kind: Exclude<AppendKind, 'commentary'>, delegationId: string | null, content: string): void {
    if (this.state !== 'live' || !this.socket) return;
    // The service refuses an append to a function-calling delegation: in tools mode it is call-wide news.
    const target = this.options.tools ? null : delegationId;
    // An empty `thinking` append is meaningful: it cancels the automatic acknowledgement.
    const chunks = content === '' ? [''] : chunkForAppend(content);
    for (const chunk of chunks) {
      this.socket.send(appendFrame(kind, `exec_${this.nextEventId++}`, target, chunk));
    }
  }

  /**
   * Have the voice say `content` aloud, in order with other spoken updates. The API refuses an
   * update it has no room for, and says so: the outcome names the text that was not accepted, so the
   * caller can retry it, give it up, or report it (see `CommentaryLane`). `result` marks a worker's
   * report on a request the person made, which the API keeps even if they speak over the voice.
   */
  speak(delegationId: string | null, content: string, result = false): Promise<CommentaryOutcome> {
    // The service refuses an append to a function-calling delegation: in tools mode it is call-wide news.
    return this.commentary.speak(this.options.tools ? null : delegationId, content, result);
  }

  /** Ask the voice to say one lesson line; the API queues it behind any active generation. */
  requestNarration(text: string, onRefused: (code: string) => void = () => undefined): boolean {
    if (this.state !== 'live') return false;
    void this.speak(null, text).then((outcome) => { if (outcome.status === 'refused') onRefused(outcome.code); });
    return true;
  }

  /** Give the delegate model the result of one function call. Follow the last one with `continueDelegate`. */
  sendToolOutput(callId: string, output: string): void {
    if (this.state !== 'live' || !this.socket) return;
    this.socket.send(toolOutputFrame(`exec_${this.nextEventId++}`, callId, output));
  }

  /** Let the delegate model carry on now that its function calls have been answered. */
  continueDelegate(): void {
    if (this.state !== 'live' || !this.socket) return;
    this.socket.send(responseCreateFrame(`exec_${this.nextEventId++}`));
  }

  /** End the call and report the final voice seconds. Safe to call twice. */
  async close(): Promise<{ usageSeconds: number }> {
    this.terminal = true;
    this.cancelConnect?.();
    this.commentary.closeAll();
    const socket = this.socket;
    if (!socket || this.state === 'closed' || this.state === 'closing') {
      if (!socket) this.setState('closed');
      return { usageSeconds: this.usageSeconds };
    }
    // Only a live line can acknowledge; after a drop nobody will, so do not wait out the grace.
    const acknowledges = this.state === 'live';
    this.setState('closing');
    this.clearTimers();
    if (acknowledges) await this.askToClose(socket);
    this.closedWaiter = null;
    this.socket = null;
    socket.close();
    this.setState('closed');
    return { usageSeconds: this.usageSeconds };
  }

  /** Tell the service we are leaving, and wait (briefly) for it to confirm. */
  private askToClose(socket: RealtimeSocket): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, CLOSE_GRACE_MS);
      this.closedWaiter = () => { clearTimeout(timer); resolve(); };
      try { socket.send(controlFrame('session.close')); }
      catch { clearTimeout(timer); resolve(); }
    });
  }

  /** Returns true for the frame that means the session has started. */
  private onFrame(data: string): boolean {
    const event = parseLiveEvent(data);
    if (!event) return false;
    switch (event.type) {
      case 'started':
        return true;
      case 'audio':
        this.handlers.onAudio?.(event.pcm);
        return false;
      case 'interrupted':
        this.handlers.onInterrupted?.();
        return false;
      case 'transcript':
        if (event.role === 'user' && event.endMs >= event.startMs) this.inputEndMs = Math.max(this.inputEndMs ?? event.endMs, event.endMs);
        this.ledger.add({ role: event.role, text: event.text, startMs: event.startMs, endMs: event.endMs });
        this.handlers.onTranscript?.(event.role, event.text, event.startMs, event.endMs);
        return false;
      case 'delegation':
        // In tools mode the delegate model acts through functions, so there is no request to build.
        if (!this.options.tools) this.onDelegation(event.id, event.offsetMs);
        return false;
      case 'tool_started':
      case 'tool_args':
      case 'tool_call':
      case 'delegate_ended':
      case 'tool_cancelled':
        this.handlers.onTool?.(event);
        return false;
      case 'usage':
        this.usageSeconds = event.seconds;
        this.handlers.onUsage?.(event.seconds);
        return false;
      case 'error': {
        // A refused spoken update is that update's own outcome, not a failure of the call.
        if (event.clientEventId !== null && this.commentary.answer(event.clientEventId, event.code)) return false;
        if (this.speech.refused(event.code)) return false;
        // Before the session starts any error is fatal (the service names the bad setting). After
        // that a rejected command leaves the call up; only the line dropping ends it.
        const fatal = this.state === 'connecting';
        if (fatal) this.startError = new Error(event.message);
        this.handlers.onError?.({ code: event.code, message: event.message, fatal });
        return false;
      }
      case 'closed':
        // The final report is authoritative: the periodic updates can lag the end of the call.
        if (event.usageSeconds !== null) this.usageSeconds = event.usageSeconds;
        if (this.state === 'closing') this.closedWaiter?.(); else this.onSocketClosed();
        return false;
      case 'appended':
        this.commentary.answer(event.clientEventId, null);
        return false;
    }
  }

  private onDelegation(id: string, offsetMs: number): void {
    settleDelegation({
      ledger: this.ledger,
      settleMs: this.options.settleMs ?? SETTLE_MS,
      maxSettleMs: this.options.maxSettleMs ?? MAX_SETTLE_MS,
      isLive: () => this.state === 'live',
      later: (fn, ms) => this.later(fn, ms),
      deliver: (delegation) => this.handlers.onDelegation?.(delegation),
    }, id, offsetMs);
  }

  sendInOrder(frame: string): void { if (this.state === 'live' && this.socket) this.input.control(frame); }
  sendImage(base64Jpeg: string): void { if (this.state === 'live' && this.socket) this.input.image(imageFrame(base64Jpeg)); }

  private onSocketClosed(): void {
    this.clearTimers();
    this.commentary.closeAll();
    this.closedWaiter?.();
    if (this.state === 'closing' || this.state === 'closed' || this.state === 'error') return;
    this.terminal = true;
    this.startError = new Error('The voice connection was closed.');
    this.setState('error');
    this.handlers.onError?.({ code: 'connection_lost', message: 'The voice connection was lost.', fatal: true });
  }

  private later(fn: () => void, ms: number): void {
    const timer = setTimeout(() => { this.timers.delete(timer); fn(); }, ms);
    this.timers.add(timer);
  }

  private clearTimers(): void {
    this.input.cancel();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  private setState(state: LiveState): void {
    if (this.state === state) return;
    this.state = state;
    this.handlers.onState?.(state);
  }
}
