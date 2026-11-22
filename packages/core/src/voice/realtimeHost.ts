/**
 * RealtimeHost - the one seam behind which all provider-specific realtime
 * speech-to-speech behaviour lives.
 *
 * Feature: 2026-07-27-realtime-voice-host (T6).
 * Decision: planning/decisions/2026-07-27-realtime-voice-host-seam.md.
 *
 * Nothing provider-specific may leak past this interface. `GeminiRealtimeHost`
 * and the deterministic `FakeHost` implement it, so the
 * runtime and its tests never depend on a vendor.
 *
 * One dispatch contract: a tool call returns a ticket and never blocks on work;
 * every result arrives later as an injected conversation item. There is no
 * synchronous path and no asynchronous path, only one path, which is what makes
 * the model's behaviour predictable and the runtime testable.
 */

/** The five tools the model may call. No more, by decision. There is
 * deliberately no `task_status`: state is pushed and re-injected on reconnect,
 * so a pull tool would be redundant surface the model could misuse. */
export type RealtimeToolName =
  | 'start_task'
  | 'update_task'
  | 'cancel_task'
  | 'answer_permission'
  | 'wait_for_user';

/** Arguments for `start_task`. Two fields only: the model declares intent, it
 * never declares execution strategy. Model tier, tool policy, workspace, and
 * locks are decided server-side by the deterministic worker router. */
export interface StartTaskArgs {
  title: string;
  instruction: string;
}
export interface UpdateTaskArgs {
  task_id: string;
  instruction: string;
}
export interface CancelTaskArgs {
  task_id: string;
}
export interface AnswerPermissionArgs {
  task_id: string;
  approved: boolean;
}
/** A legal way for the model to stay silent on background noise without
 * narrating the room. A no-op by design. */
export type WaitForUserArgs = Record<string, never>;

export interface RealtimeToolArgs {
  start_task: StartTaskArgs;
  update_task: UpdateTaskArgs;
  cancel_task: CancelTaskArgs;
  answer_permission: AnswerPermissionArgs;
  wait_for_user: WaitForUserArgs;
}

/** One tool call from the model. `callId` correlates the ticket the host
 * returns for it. */
export interface RealtimeToolCall<N extends RealtimeToolName = RealtimeToolName> {
  name: N;
  callId: string;
  args: RealtimeToolArgs[N];
}

/** The immediate ticket returned for a tool call, in ~10ms. It acknowledges
 * receipt; it is never the result of the work. */
export interface ToolTicket {
  callId: string;
  accepted: boolean;
  /** Present when `accepted` is false: why the call was refused (e.g. a guard
   * rejection). Spoken/handled by the model. */
  reason?: string;
  /** The task this call created or targeted, when applicable. */
  taskId?: string;
}

/** Floor control for an injected item: how it competes for the model's voice.
 * Maps to the provider's interruption and idle-delivery controls. */
export type InjectionFloor = 'now' | 'when_free' | 'silent';

/** A server-originated item injected into the conversation: a task result, a
 * permission request, a blocked/failed notice, or silent progress for the UI. */
export interface InjectedItem {
  /** Correlates to a tool call when this is that call's eventual result. */
  callId?: string;
  taskId?: string;
  text: string;
  floor: InjectionFloor;
}

export type RealtimeHostState = 'idle' | 'connecting' | 'live' | 'closed' | 'error';

/** Provider-reported token accounting for one completed response. Costs are
 * deliberately absent: the provider wire reports usage, not an invoice. */
export interface RealtimeUsage {
  requestId: string;
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  audioInputTokens: number;
  audioOutputTokens: number;
  totalTokens: number;
  /** Accepted input PCM duration in milliseconds when reported by the voice relay. */
  audioInputMs?: number;
}

/** Callbacks the runtime registers on the host. */
export interface RealtimeHostHandlers {
  /** PCM16 @ 24kHz to play through exec-audiod. */
  onAudio?(pcm: Buffer): void;
  /** The model called one of the five tools. The runtime validates, guards,
   * dispatches, and returns a ticket. */
  onToolCall?(call: RealtimeToolCall): Promise<ToolTicket> | ToolTicket;
  /** Parallel transcript for UI and SQLite, not the response path. */
  onTranscript?(role: 'user' | 'assistant', text: string, final: boolean): void;
  /** Provider-reported accounting from a completed response. */
  onUsage?(usage: RealtimeUsage): void;
  onStateChange?(state: RealtimeHostState): void;
}

/** The provider-agnostic realtime conversation. */
export interface RealtimeHost {
  readonly state: RealtimeHostState;
  connect(handlers: RealtimeHostHandlers): Promise<void>;
  /** Uplink PCM16 @ 24kHz from exec-audiod (already AEC'd and VAD-gated). */
  sendAudio(pcm: Buffer): void;
  /** Marks the end of a segmented speech burst (`ship_all: false`) when known. */
  endAudioTurn?(): void;
  inject(item: InjectedItem): void;
  /** Prime conversation context without eliciting a response. Used to rebuild a
   * rolled-over session deterministically from durable state, so a reconnect
   * restores context with no model inference call. */
  seed(context: string): void;
  /** Barge-in: cancel the model's in-progress speech. Interrupting speech never
   * cancels the underlying work. */
  cancelResponse(): void;
  close(): Promise<void>;
}

/** Floor-control mapping from a worker event kind to an injection floor. The
 * one place the three-way policy is defined, shared by every host.
 *
 * - permission, blocked, failed: interrupt now, the user must hear it.
 * - completed: queue and flush when the model is idle.
 * - progress: never reaches the model; UI only. */
export function floorForEventKind(
  kind: 'permission' | 'blocked' | 'failed' | 'completed' | 'progress',
): InjectionFloor {
  switch (kind) {
    case 'permission':
    case 'blocked':
    case 'failed':
      return 'now';
    case 'completed':
      return 'when_free';
    case 'progress':
      return 'silent';
  }
}
