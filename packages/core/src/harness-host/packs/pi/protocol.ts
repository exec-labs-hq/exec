/**
 * Narrow, documented slice of Pi RPC mode used by Exec.
 *
 * Source: https://pi.dev/docs/latest/rpc
 * Verified against the documented strict-JSONL protocol on 2026-07-31.
 *
 * Pi deliberately has a much larger RPC surface. This pack relies only on the
 * commands and events below, so an unrelated Pi feature cannot become an
 * undocumented Exec dependency.
 */

export const PI_COMMAND = {
  abort: 'abort',
  getAvailableModels: 'get_available_models',
  getCommands: 'get_commands',
  getState: 'get_state',
  prompt: 'prompt',
  setModel: 'set_model',
  switchSession: 'switch_session',
  extensionUiResponse: 'extension_ui_response',
} as const;

export const PI_EVENT = {
  agentEnd: 'agent_end',
  agentStart: 'agent_start',
  agentSettled: 'agent_settled',
  extensionUiRequest: 'extension_ui_request',
  messageEnd: 'message_end',
  messageStart: 'message_start',
  messageUpdate: 'message_update',
  toolExecutionEnd: 'tool_execution_end',
  toolExecutionStart: 'tool_execution_start',
  turnEnd: 'turn_end',
  turnStart: 'turn_start',
} as const;

export interface PiModel {
  readonly provider?: string;
  readonly id?: string;
  readonly name?: string;
  readonly displayName?: string;
  readonly description?: string;
}

export interface PiState {
  readonly model?: PiModel | null;
  readonly isStreaming?: boolean;
  readonly sessionFile?: string;
  readonly sessionId?: string;
}

export interface PiCommandDescriptor {
  readonly name?: string;
  readonly description?: string;
  readonly source?: 'extension' | 'prompt' | 'skill' | string;
}

/**
 * Pi assistant messages expose content and a creation timestamp.
 *
 * There is no `id`: `AssistantMessage` in `@earendil-works/pi-ai` carries only a
 * timestamp, and `message_start` and `message_end` repeat the same one for one
 * message. Exec still anchors its own item identity at `message_start` rather
 * than trusting that, because timestamp stability is a provider implementation
 * detail and not a protocol guarantee.
 */
export interface PiAssistantMessage {
  readonly id?: string;
  readonly role?: string;
  readonly content?: unknown;
  readonly text?: string;
  readonly timestamp?: number;
}

/**
 * The streaming half of `message_update`.
 *
 * Pi deliberately omits the cumulative assistant message from this frame - see
 * `dist/modes/json-event.js` in the Pi package, which strips it and documents
 * that `message_start` supplies the initial message and `message_end` the final
 * authoritative one. A reader that waits for `message.role === 'assistant'`
 * here waits forever, which is exactly how Exec came to drop every Pi delta.
 *
 * `text_delta` is the only member that is assistant prose. `thinking_delta` is
 * reasoning, which the committed message does not contain, and `toolcall_delta`
 * belongs to the tool item lifecycle.
 */
export interface PiAssistantMessageEvent {
  readonly type?: string;
  readonly contentIndex?: number;
  readonly delta?: string;
}

/** Durable current state returned by the documented `get_state` command. */
export interface PiStateResult {
  readonly model?: PiModel | null;
  readonly isStreaming?: boolean;
  readonly sessionFile?: string;
  readonly sessionId?: string;
}

/** There is no compatibility floor yet: manual QA pins it before UI enablement. */
export const PI_ADAPTER_PROTOCOL_VERSION = 'pi-rpc/1.0.0';
