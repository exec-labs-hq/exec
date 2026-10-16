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
  setThinkingLevel: 'set_thinking_level',
  switchSession: 'switch_session',
  extensionUiResponse: 'extension_ui_response',
} as const;

export const PI_EVENT = {
  agentEnd: 'agent_end',
  agentStart: 'agent_start',
  agentSettled: 'agent_settled',
  extensionError: 'extension_error',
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
  /** True when this model reasons at all. False means there is no dial. */
  readonly reasoning?: boolean;
  /**
   * Per-model thinking controls, keyed by Pi's own level names.
   *
   * Tristate, and documented as such in `docs/models.md`: a missing key means
   * the standard levels (`off` through `high`) use the provider default while
   * `xhigh` and `max` are unsupported, a string means the level is supported,
   * and `null` means it is hidden. {@link piThinkingLevels} is that rule.
   */
  readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
}

/**
 * Pi's thinking levels, weakest first.
 *
 * Source: `docs/rpc.md` -> `set_thinking_level`, and `docs/models.md` ->
 * "Thinking Level Map". Confirmed against `pi 0.84.4`, whose
 * `get_available_thinking_levels` answers exactly this list minus the levels a
 * model's map hides.
 */
export const PI_THINKING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

/** The extended levels a model must opt into by name. */
const PI_EXTENDED_LEVELS = new Set(['xhigh', 'max']);

/**
 * The thinking levels one model actually offers.
 *
 * This is Pi's own rule, applied to Pi's own data, so Exec's meter shows the
 * same rungs Pi's Shift+Tab cycle does - including the two extended ones that
 * a model has to name explicitly.
 */
export function piThinkingLevels(model: PiModel): string[] {
  if (model.reasoning !== true) return [];
  const map = model.thinkingLevelMap;
  return PI_THINKING_LEVELS.filter((level) => {
    const mapped = map?.[level];
    if (mapped === null) return false;
    if (typeof mapped === 'string') return true;
    return !PI_EXTENDED_LEVELS.has(level);
  });
}

export interface PiState {
  readonly model?: PiModel | null;
  readonly thinkingLevel?: string;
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
  readonly usage?: PiUsage;
}

/** The per-response usage Pi attaches to final assistant messages. */
export interface PiUsage {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly reasoning?: number;
  readonly totalTokens?: number;
  readonly cost?: PiUsageCost;
}

/** Pi's own USD estimate, split by token category when it is available. */
export interface PiUsageCost {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
  readonly total?: number;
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
  /** The level this session is currently running at. */
  readonly thinkingLevel?: string;
  readonly isStreaming?: boolean;
  readonly sessionFile?: string;
  readonly sessionId?: string;
}

/** There is no compatibility floor yet: manual QA pins it before UI enablement. */
export const PI_ADAPTER_PROTOCOL_VERSION = 'pi-rpc/1.0.0';
