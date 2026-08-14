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

/** Pi assistant messages expose content and a stable creation timestamp. */
export interface PiAssistantMessage {
  readonly id?: string;
  readonly role?: string;
  readonly content?: unknown;
  readonly text?: string;
  readonly timestamp?: number;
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
