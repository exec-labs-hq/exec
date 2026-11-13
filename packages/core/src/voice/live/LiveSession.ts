/** One injected voice socket: PCM uplink, provider events and bounded close. */

import type { RealtimeSocket } from '../realtime/socket.js';
import { wsSocketFactory } from '../realtime/socket.js';
import { TranscriptLedger } from './ledger.js';
import { InputAudioPacer } from './InputAudioPacer.js';
import type { LiveHandlers, LiveSessionOptions, LiveState } from './sessionTypes.js';
import {
  appendFrame, chunkForAppend, controlFrame, LIVE_BYTES_PER_MS, parseLiveEvent,
  responseCreateFrame, startFrame, toolOutputFrame, type AppendKind,
} from './protocol.js';

export type { Delegation, LiveHandlers, LiveSessionOptions, LiveState } from './sessionTypes.js';

/** The service itself. Production connects through the Exec API relay instead (see `url`). */
export const LIVE_SERVICE_URL = 'wss://api.openai.com/v1/live/sessions';
/** How long to wait for the final usage report before closing anyway. */
const CLOSE_GRACE_MS = 3_000;
/** The last words are still being transcribed when a delegation arrives; wait for them. */
const SETTLE_MS = 350;
const MAX_SETTLE_MS = 1_500;

export class LiveSession {
  state: LiveState = 'idle';
  readonly ledger = new TranscriptLedger();

  private readonly options: LiveSessionOptions;
  private socket: RealtimeSocket | null = null;
  private handlers: LiveHandlers = {};
  private nextEventId = 0;
  private usageSeconds = 0;
  private inputEndMs: number | null = null;
  private closedWaiter: (() => void) | null = null;
  private inputMuted = false;
  private sentAudioBytes = 0;
  /** Why the service refused to start, kept so `connect` can reject with the real reason. */
  private startError: Error | null = null;
  private terminal = false;
  private cancelConnect: (() => void) | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly input = new InputAudioPacer(() => this.socket, error => this.handlers.onError?.(error));

  constructor(options: LiveSessionOptions) { this.options = options; }

  /** Open the session. Resolves once the service says it started, rejects if it cannot. */
  async connect(handlers: LiveHandlers): Promise<void> {
    if (this.terminal) throw new Error('The voice connection was cancelled.');
    this.handlers = handlers;
    this.setState('connecting');
    let credential: string;
    try {
      credential = await this.options.authorization();
    } catch (error) {
      if (!this.terminal) this.setState('error');
      throw error;
    }
    if (this.terminal) throw new Error('The voice connection was cancelled.');
    const socket = (this.options.socketFactory ?? wsSocketFactory)(this.options.url ?? LIVE_SERVICE_URL, {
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
          model: this.options.model ?? 'gpt-live-1',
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
        if (this.socket !== socket || this.state === 'closed') return;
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
    this.control('session.input_audio.mute');
  }

  unmute(): void {
    if (!this.inputMuted || this.state !== 'live' || !this.socket) return;
    this.inputMuted = false;
    this.control('session.input_audio.unmute');
  }

  /** Tell the voice about a delegation, or the whole session (`null`): `commentary` is spoken, `thinking`
   * is background, `instructions` steers it. Long text is split so nothing is refused. */
  append(kind: AppendKind, delegationId: string | null, content: string): void {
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
   * Ask the voice to say one lesson line; false unless the call is live. The line itself is the
   * commentary: the service speaks commentary, and a wrapper such as "say this word for word" was
   * itself read aloud (measured), most often when the line queued behind speech.
   */
  requestNarration(text: string): boolean {
    if (this.state !== 'live') return false;
    this.append('commentary', null, text);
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
        this.handlers.onTool?.(event);
        return false;
      case 'usage':
        this.usageSeconds = event.seconds;
        this.handlers.onUsage?.(event.seconds);
        return false;
      case 'error': {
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
        this.closedWaiter?.();
        return false;
      case 'appended':
        return false;
    }
  }

  /** Hand the delegation on once the person's last words are transcribed: after a short quiet. */
  private onDelegation(id: string, offsetMs: number): void {
    const settleMs = this.options.settleMs ?? SETTLE_MS;
    const maxMs = this.options.maxSettleMs ?? MAX_SETTLE_MS;
    const startedAt = Date.now();
    let lastHeard = this.ledger.lastUserEndMs;
    const check = (): void => {
      if (this.state !== 'live') return;
      const heard = this.ledger.lastUserEndMs;
      const caughtUp = heard >= offsetMs;
      const quiet = heard === lastHeard;
      lastHeard = heard;
      if ((caughtUp && quiet) || Date.now() - startedAt >= maxMs) {
        this.handlers.onDelegation?.({
          id,
          offsetMs,
          request: this.ledger.takeUserRequest(),
          context: this.ledger.recent(),
        });
        return;
      }
      this.later(check, settleMs);
    };
    this.later(check, settleMs);
  }

  private control(type: Parameters<typeof controlFrame>[0]): void {
    if (this.state === 'live' && this.socket) this.input.control(controlFrame(type));
  }

  private onSocketClosed(): void {
    this.clearTimers();
    this.closedWaiter?.();
    if (this.state === 'closing' || this.state === 'closed') return;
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
