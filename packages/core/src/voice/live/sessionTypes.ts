/**
 * The shapes a spoken conversation exchanges with whatever owns it: what it reports, and how it is set up.
 * Split from `LiveSession` so the class stays about behaviour.
 */

import type { RealtimeSocketFactory } from '../realtime/socket.js';
import type { LiveEvent, LiveToolSpec } from './protocol.js';

export type LiveState = 'idle' | 'connecting' | 'live' | 'closing' | 'closed' | 'error';

/** What became of a spoken update handed to `LiveSession.speak`. */
export type CommentaryOutcome =
  /** The API accepted it, or its answer was lost; it is not sent again. */
  | { status: 'sent' }
  /** The API refused it. `remaining` is the text that was not accepted; earlier parts were. */
  | { status: 'refused'; remaining: string; code: string }
  /** The call ended before the update was accepted. */
  | { status: 'closed' };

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
  /** PCM16 @ 24 kHz to play; provider chunks may arrive in bursts. */
  onAudio?(pcm: Buffer): void;
  /** The provider cancelled its generation: discard queued output immediately. */
  onInterrupted?(): void;
  onTranscript?(role: 'user' | 'assistant', text: string, startMs: number, endMs: number): void;
  onDelegation?(delegation: Delegation): void;
  /** Normalized function lifecycle, including cancellation. Tools mode only. */
  onTool?(event: Extract<LiveEvent, { type: 'tool_started' | 'tool_args' | 'tool_call' | 'delegate_ended' | 'tool_cancelled' }>): void;
  /** Cumulative accepted input audio seconds, a snapshot rather than an increment. */
  onUsage?(seconds: number): void;
  /** A command or the session failed. `fatal` means the session is over. */
  onError?(error: { code: string; message: string; fatal: boolean }): void;
}

export interface LiveSessionOptions {
  model?: string;
  instructions: string;
  /** `null` leaves the voice to the service. */
  voice: string | null;
  /** Explicit destination; production passes the authenticated Exec API endpoint. */
  url: string;
  acknowledgementDelayMs?: number;
  /**
   * The functions the voice can use. The API turns these into provider-native declarations.
   * Without tools, legacy delegated requests use `onDelegation`.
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
