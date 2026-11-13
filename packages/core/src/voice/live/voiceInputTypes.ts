/**
 * What a spoken conversation is given to work with, and what it reports.
 * Split from `LiveVoiceInput` so the class stays about behaviour.
 */

import type { AudioSubstrate } from '../realtime/audioSubstrate.js';
import type { RealtimeSocketFactory } from '../realtime/socket.js';
import type { BackendTask } from './LiveCall.js';
import type { NarrationPhase } from './Narrator.js';

export type EndReason = 'idle' | 'stopped' | 'connection_lost';
export type UpdateKind = 'progress' | 'say' | 'done' | 'failed';

export interface LiveVoiceInputDeps {
  substrate: AudioSubstrate;
  /** The Exec API relay. The provider key never reaches this process. */
  url: string;
  authorization(): Promise<string>;
  /** `null` leaves the choice to the service. */
  voice: string | null;
  onSessionStarted(record: { id: string; startedAt: number }): void;
  onSessionEnded(id: string, reason: EndReason, voiceSeconds: number): void;
  /** The person asked for something. The desktop sends it to their conversation. */
  onRequest(task: BackendTask, sessionId: string): void;
  onSpeaking(speaking: boolean): void;
  /** A validated turn, or work it asked for, is pending with nothing audible yet. Real events only. */
  onThinking?(thinking: boolean): void;
  /** A question was sent and nothing has answered it audibly for a moment: the person should hear it is being worked on. */
  onAwaitingReply?(): void;
  /** The delegate model called a function the desktop owns. Answer with `toolResult`. */
  onToolCall?(call: { callId: string; name: string; args: Record<string, unknown> }): void;
  /** One step of a lesson is complete while the lesson is still being written. */
  onLessonStep?(callId: string, index: number, title: string | null, step: unknown): void;
  /** A partial streamed lesson must release its matching desktop player and grant. */
  onLessonAborted?(callId: string): void;
  /** A lesson line from `narrate` became audible, ended, or never happened. */
  onNarration?(id: string, phase: NarrationPhase): void;
  /** A line for the host log about how a call went. Never what was said. */
  onDiagnostic?(line: string): void;
  /** What was said, as the service heard and spoke it. For captions and diagnostics. */
  onTranscript?(role: 'user' | 'assistant', text: string): void;
  /** Connecting failed after retries. */
  onUnavailable(): void;
  newId(): string;
  socketFactory?: RealtimeSocketFactory;
  instructions?: string;
  /** Hang up after this long with nothing happening. */
  idleMs?: number;
  /** Silence sent after the key is released, so the service ends the turn. */
  tailSilenceMs?: number;
  /** Speech kept while the connection opens. */
  preBufferMs?: number;
  taskTimeoutMs?: number;
  settleMs?: number;
  retryDelayMs?: number;
  /** How long audio from the old reply stays dropped after the person finishes speaking. */
  floorGraceMs?: number;
  /** Voice held back until this much is in hand, so a late packet does not break a phrase. 0 (default) plays at once. */
  playoutBufferMs?: number;
  /** How long the voice must be quiet before a lesson line counts as finished. */
  lineEndQuietMs?: number;
  /** How long a function the desktop owns may take before the delegate model is told it failed. */
  toolTimeoutMs?: number;
  /** How long a submitted turn may go unanswered before it stops counting as thinking. */
  thinkingTimeoutMs?: number;
  /** How long a sent question waits in silence before `onAwaitingReply`. */
  awaitingCueMs?: number;
  /** How long to wait for the live voice session handshake before failing the attempt. */
  connectTimeoutMs?: number;
}
