/**
 * The shapes a spoken conversation exchanges with whatever owns it: what it reports, and how it is set up.
 * Split from `LiveSession` so the class stays about behaviour.
 */

import type { RealtimeSocketFactory } from '../realtime/socket.js';
import type { LiveEvent, LiveToolSpec } from './protocol.js';

export type LiveState = 'idle' | 'connecting' | 'live' | 'closing' | 'closed' | 'error';

export interface Delegation {
  id: string;
  /** Session time the voice model decided to delegate. */
  offsetMs: number;
  /** What the person asked, from their transcribed words. Empty if nothing new was heard. */
  request: string;
  /** The recent exchange, oldest first, for the agent's context. */
  context: string[];
}

export interface LiveHandlers {
  onState?(state: LiveState): void;
  /** PCM16 @ 24 kHz to play. A continuous stream, silence included. */
  onAudio?(pcm: Buffer): void;
  onTranscript?(role: 'user' | 'assistant', text: string, startMs: number, endMs: number): void;
  onDelegation?(delegation: Delegation): void;
  /** A function call from the delegate model: started, argument pieces, finished, run ended. Tools mode only. */
  onTool?(event: Extract<LiveEvent, { type: 'tool_started' | 'tool_args' | 'tool_call' | 'delegate_ended' }>): void;
  /** Cumulative voice seconds, a snapshot rather than an increment. */
  onUsage?(seconds: number): void;
  /** A command or the session failed. `fatal` means the session is over. */
  onError?(error: { code: string; message: string; fatal: boolean }): void;
}

export interface LiveSessionOptions {
  model?: string;
  instructions: string;
  /** `null` leaves the voice to the service. */
  voice: string | null;
  /** Where to connect. Defaults to the service; the app passes the Exec API relay. */
  url?: string;
  acknowledgementDelayMs?: number;
  /**
   * The functions the voice can use. With them the call runs in tools mode: the voice answers at
   * once and a delegate model calls these. Without, a delegation is a plain request (`onDelegation`).
   */
  tools?: readonly LiveToolSpec[];
  /** The bearer credential for this connection. Never logged. */
  authorization(): Promise<string>;
  socketFactory?: RealtimeSocketFactory;
  /** Injected so tests do not wait in real time. */
  settleMs?: number;
  maxSettleMs?: number;
  connectTimeoutMs?: number;
}
