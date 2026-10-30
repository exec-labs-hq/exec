/**
 * The slice of the Codex app-server protocol that Exec uses.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 *
 * ## Provenance
 *
 * Every name here was read out of the installed Codex's own generated schema:
 *
 * ```sh
 * codex app-server generate-json-schema --out <dir>
 * ```
 *
 * Nothing is guessed, and nothing private is assumed. `codexSchemaConformance`
 * in the test suite re-derives these names from that command against the
 * installed binary, so a vendor rename fails a test instead of failing a user.
 * Verified against `codex-cli 0.145.0`.
 *
 * ## Why a hand-written narrow slice rather than generated bindings
 *
 * Codex advertises 89 client methods and 70 server notifications. Exec uses 6 and
 * 8. Generating the whole surface would produce thousands of lines of types for
 * account management, marketplace, plugins, and realtime audio that this adapter
 * must never touch, and would couple the build to a vendor CLI being installed.
 *
 * The narrow slice is the honest boundary: it states exactly what Exec depends
 * on, so the conformance test can check exactly that and nothing more.
 */

/** Client -> server methods Exec calls. Source: `ClientRequest.json`. */
export const CODEX_METHOD = {
  initialize: 'initialize',
  threadStart: 'thread/start',
  threadResume: 'thread/resume',
  turnStart: 'turn/start',
  turnSteer: 'turn/steer',
  turnInterrupt: 'turn/interrupt',
  modelList: 'model/list',
} as const;

/** Client -> server notifications. Source: `ClientNotification.json`. */
export const CODEX_NOTIFY = {
  initialized: 'initialized',
} as const;

/**
 * Server -> client notifications Exec maps to UI events.
 * Source: `ServerNotification.json`.
 *
 * The rest are ignored on purpose. Ignoring is not a gap: an unmapped
 * notification is one Exec has no honest way to render, and inventing a
 * rendering for it is exactly the false-fidelity the plan forbids.
 */
export const CODEX_EVENT = {
  threadStarted: 'thread/started',
  turnStarted: 'turn/started',
  turnCompleted: 'turn/completed',
  itemStarted: 'item/started',
  itemCompleted: 'item/completed',
  agentMessageDelta: 'item/agentMessage/delta',
  reasoningSummaryTextDelta: 'item/reasoning/summaryTextDelta',
  reasoningSummaryPartAdded: 'item/reasoning/summaryPartAdded',
  tokenUsageUpdated: 'thread/tokenUsage/updated',
  error: 'error',
} as const;

/**
 * Server -> client *requests*, which block Codex until Exec answers.
 * Source: `ServerRequest.json`.
 *
 * These are the approval prompts. Leaving one unanswered presents to the user as
 * a task that never finishes, so the adapter must answer every one it receives,
 * including with a denial when it cannot ask the user.
 */
export const CODEX_APPROVAL = {
  commandExecution: 'item/commandExecution/requestApproval',
  fileChange: 'item/fileChange/requestApproval',
} as const;

/**
 * Approval decisions.
 * Source: `CommandExecutionApprovalDecision`, `FileChangeApprovalDecision`.
 *
 * The two denials are **not** interchangeable, and the vendor descriptions say why:
 *
 * - `decline` -- "User denied the command. The agent will continue the turn."
 * - `cancel`  -- "User denied the command. The turn will also be immediately interrupted."
 *
 * So a user pressing "Don't allow" sends `decline`: they refused one action, not
 * the whole task. Releasing a block during teardown sends `cancel`, because there
 * is no turn left to continue and leaving it running would orphan work.
 *
 * There is no `reject`. An earlier draft of this adapter used it, and
 * `codexSchemaConformance` caught it: Codex would have errored on every denial,
 * leaving the agent blocked and the task apparently frozen.
 *
 * `acceptForSession` is deliberately not offered by Exec's approval card in T4.
 * A session-scoped blanket approval is a security decision that needs its own
 * design; silently widening a one-time approval would be worse than not offering
 * the option at all.
 */
export const CODEX_DECISION = {
  accept: 'accept',
  acceptForSession: 'acceptForSession',
  /** User refused this action; the agent keeps working on the task. */
  decline: 'decline',
  /** Release the block and stop the turn. Used when the session is going away. */
  cancel: 'cancel',
} as const;

export type CodexDecision = (typeof CODEX_DECISION)[keyof typeof CODEX_DECISION];

/** `ThreadItem.type` values. Source: `ItemCompletedNotification.json`. */
export const CODEX_ITEM_TYPE = {
  userMessage: 'userMessage',
  agentMessage: 'agentMessage',
  reasoning: 'reasoning',
  plan: 'plan',
  commandExecution: 'commandExecution',
  fileChange: 'fileChange',
  mcpToolCall: 'mcpToolCall',
  dynamicToolCall: 'dynamicToolCall',
  webSearch: 'webSearch',
  imageView: 'imageView',
  contextCompaction: 'contextCompaction',
  sleep: 'sleep',
} as const;

/** `Turn.status`. Source: `TurnStartResponse.json` -> `Turn`. */
export type CodexTurnStatus = 'inProgress' | 'completed' | 'interrupted' | 'failed' | string;

/** Response of `initialize`. Source: `v1/InitializeResponse.json`. */
export interface CodexInitializeResult {
  userAgent?: string;
  codexHome?: string;
}

/** Response of `thread/start` and `thread/resume`. Source: `ThreadStartResponse.json`. */
export interface CodexThreadResult {
  thread: { id: string; cwd?: string };
  cwd?: string;
  model?: string;
  modelProvider?: string;
  approvalPolicy?: string;
}

/** Response of `turn/start`. Source: `TurnStartResponse.json`. */
export interface CodexTurnResult {
  turn: { id: string; status?: CodexTurnStatus };
}

/**
 * One reasoning-effort rung a model advertises.
 * Source: `ModelListResponse.json` -> `ReasoningEffortOption`.
 *
 * `reasoningEffort` is typed by the vendor as "a non-empty reasoning effort
 * value advertised by the model" - a plain string, not an enum, and the catalog
 * proves why: as of `codex-cli 0.153.4` the rungs range from four (`gpt-5.2`)
 * to six (`gpt-5.6-sol`: low, medium, high, xhigh, max, ultra), and which model
 * has which is not derivable from its name.
 */
export interface CodexReasoningEffortOption {
  reasoningEffort: string;
  description?: string;
}

/** One entry of `model/list`. Source: `ModelListResponse.json` -> `Model`. */
export interface CodexModel {
  id: string;
  displayName?: string;
  description?: string;
  isDefault?: boolean;
  hidden?: boolean;
  /** Ordered weakest first by the vendor. Required by the schema. */
  supportedReasoningEfforts?: CodexReasoningEffortOption[];
  /** Per model, not per vendor: `gpt-6-astra` defaults to `low`. */
  defaultReasoningEffort?: string;
}

export interface CodexModelListResult {
  data?: CodexModel[];
  nextCursor?: string | null;
}

/** A thread item as it appears in `item/started` and `item/completed`. */
export interface CodexThreadItem {
  id: string;
  type: string;
  text?: string;
  command?: string | string[];
  status?: string;
  exitCode?: number | null;
  changes?: unknown;
  tool?: string;
  server?: string;
  query?: string;
  path?: string;
  aggregatedOutput?: string;
  /** `reasoning` items: the user-facing summary sections. */
  summary?: string[];
  /** `reasoning` items: raw reasoning text, often empty for hosted models. */
  content?: string[];
  /** `sleep` items: how long the agent waited, in milliseconds. */
  durationMs?: number;
}

/** `item/started` and `item/completed` params. */
export interface CodexItemNotification {
  threadId: string;
  turnId: string;
  item: CodexThreadItem;
}

/** `item/agentMessage/delta` params. */
export interface CodexAgentMessageDelta {
  threadId: string;
  turnId: string;
  itemId: string;
  delta: string;
}

/**
 * `item/reasoning/summaryTextDelta` and `item/reasoning/summaryPartAdded` params.
 * Source: `ReasoningSummaryTextDeltaNotification.json`, `ReasoningSummaryPartAddedNotification.json`.
 */
export interface CodexReasoningSummaryNotification {
  threadId: string;
  turnId: string;
  itemId: string;
  summaryIndex: number;
  /** Present on text deltas only. */
  delta?: string;
}

/** `turn/started` and `turn/completed` params. */
export interface CodexTurnNotification {
  threadId: string;
  turn: { id: string; status?: CodexTurnStatus; error?: { message?: string } | null };
}

/** One token counter set in `thread/tokenUsage/updated`. */
export interface CodexTokenUsageBreakdown {
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  totalTokens?: number;
}

/** `thread/tokenUsage/updated` params from Codex's app-server schema. */
export interface CodexTokenUsageNotification {
  threadId?: string;
  turnId?: string;
  tokenUsage?: {
    last?: CodexTokenUsageBreakdown;
    total?: CodexTokenUsageBreakdown;
  };
}

/** `error` notification params. */
export interface CodexErrorNotification {
  message?: string;
  threadId?: string;
}

/**
 * Minimum Codex version this adapter is verified against.
 *
 * Compatibility is pinned by range rather than exact match: patch releases of a
 * CLI must not make Exec claim the agent is unavailable. A *lower* version is
 * reported as `incompatible` with a user-safe upgrade message instead of failing
 * at the first unknown method, which would surface as a mid-task crash.
 */
export const CODEX_MINIMUM_VERSION = '0.145.0';

/** The `clientInfo` Codex records for this integration. */
export const CODEX_CLIENT_INFO = {
  name: 'exec',
  title: 'Exec',
} as const;
