import type { HarnessRuntimeEvent } from './runtimeEvent.js';

/**
 * Harness Host protocol v1 — the NDJSON seam between the Tauri host and the
 * Harness Host process.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T2).
 * Technical PRD: `planning/technical-prds/2026-07-30-harness-host.md`.
 * Decision: `planning/decisions/2026-07-30-harness-host-runtime-boundary.md`.
 *
 * This file is the single source of truth. `npm run protocol` regenerates the
 * JSON Schema, the TypeScript types, and (through `build.rs` and typify) the Rust
 * types. Neither side hand-writes a message struct, so the two cannot drift.
 *
 * ```text
 * Renderer          Rust                               Harness Host (this seam)
 * --------          ----                               ------------------------
 * typed intent  ->  harness_* Tauri command  ->  request  ->  adapter call
 * typed event   <-  Tauri event              <-  event    <-  native protocol
 *                                                              |-- Codex app-server
 *                                                              |-- Pi RPC
 *                                                              `-- Claude Agent SDK
 * ```
 *
 * ## What this contract is, and is not
 *
 * It shares only what safe desktop behavior needs: session lifecycle, declared
 * capabilities, bounded events, and cancellation. It deliberately does **not**
 * normalize vendor models, slash commands, permissions, or conversational
 * semantics. A capability a harness does not have is absent, never simulated.
 *
 * ## Design rules that the shapes below encode
 *
 * 1. **The host is not an agent.** There is no message here that asks the
 *    Harness Host to choose a model, rewrite user text, or run a tool.
 * 2. **Request/response is correlated.** Every request carries an `id`; every
 *    response echoes it. A reply for an unknown id is dropped, which is what
 *    makes a restart safe.
 * 3. **Events are ordered per scope.** `sequence` increases monotonically within
 *    one `sessionId`, or within the host scope when `sessionId` is null. The
 *    Rust bridge rejects a gap or a repeat instead of rendering it.
 * 4. **The wire vocabulary matches the ledger vocabulary.** `SessionPhase` uses
 *    the same tokens as the `conversations.state` CHECK constraint, so no
 *    translation table sits between the seam and durable history. A translation
 *    table is a place for the two to disagree.
 * 5. **Nothing here carries a secret, a command line, or a local port.** The
 *    renderer must never be able to reconstruct how a harness is launched.
 */

// --- identity and capability -------------------------------------------------

/**
 * A harness identifier, for example `codex`, `pi`, or `claude_code`.
 *
 * Deliberately an open string rather than a closed union: adding an audited pack
 * must not require a protocol version bump, and the renderer derives its controls
 * from declared capabilities rather than from a hard-coded list of vendors.
 */
export type HarnessId = string;

/**
 * How complete an integration is allowed to claim to be.
 * `A` structured protocol or SDK, `B` documented but reduced fidelity,
 * `C` launch/reveal only and never presented as a rich integration.
 */
export type HarnessTier = 'A' | 'B' | 'C';

/** Whether a harness can be used right now, and if not, why not. */
export type HarnessReadiness =
  | 'ready'
  | 'not_installed'
  | 'needs_sign_in'
  | 'incompatible'
  | 'error';

/**
 * The lifecycle of one bound conversation.
 *
 * Tokens match `conversations.state` in the durable ledger exactly. `waiting`
 * means the harness is blocked on the user (an approval or a question).
 */
export type SessionPhase =
  | 'creating'
  | 'ready'
  | 'working'
  | 'waiting'
  | 'idle'
  | 'failed'
  | 'closed';

/**
 * How a harness accepts mid-turn steering or message injection (`O4.1`).
 * - `steer`: injects directly into the active turn (`codex`, `pi`).
 * - `boundary`: pushes into the session stream for delivery at the next turn/tool boundary (`claude_code`).
 * - `none`: requires the turn to settle before a new prompt can be sent.
 */
export type HarnessMidTurnInput = 'steer' | 'boundary' | 'none';

/** File mutation policy enforced at the harness boundary (`O4.2`, `OR.6`). */
export type HarnessFilePolicy = 'read_only' | 'mutating';

/** Why a mid-turn injection could not be delivered (`O4.1`). */
export type SessionInjectFailReason = 'no_active_turn' | 'turn_mismatch' | 'unsupported';

/**
 * What a harness can actually do, as declared by its own adapter.
 *
 * The renderer builds its controls from this and nothing else. An absent
 * capability renders as absent, not as a disabled version of someone else's
 * feature.
 */
export interface HarnessCapabilities {
  /** Where credentials live. `none` means the harness needs no sign-in. */
  authentication: 'native_cli' | 'api_key' | 'both' | 'none';
  /** When a model may be chosen, if at all. */
  modelSelection: 'new_session' | 'in_session' | 'native_default_only' | 'none';
  /** Whether the command list is discovered live, fixed, or absent. */
  commandDiscovery: 'dynamic' | 'static' | 'none';
  /** Whether discovered commands can actually be executed through this seam. */
  executableCommands: boolean;
  /** How the harness asks permission, if at all. */
  approvals: 'native_interactive' | 'run_scoped' | 'none';
  /** Whether a session survives a process restart and can be resumed. */
  persistentSessions: boolean;
  /** Whether an in-flight turn can be interrupted. */
  interrupt: boolean;
  /** Whether the harness can ask the user a free-form question. */
  questions: boolean;
  /** Whether the harness exposes plugins, extensions, or MCP configuration. */
  pluginsOrExtensions: boolean;
  /** Whether a settled turn is contractually expected to contain assistant output. */
  terminalAssistantContract: 'required' | 'optional' | 'not_applicable';
  /** Authoritative native history available after a Host or app restart. */
  nativeReconciliation: 'full' | 'snapshot' | 'session_file' | 'none';
  /** How the harness accepts mid-turn steering (`O4.1`). Defaults to `none` when omitted. */
  midTurnInput?: HarnessMidTurnInput;
}

/**
 * One place a person can configure this harness.
 *
 * Targets are declared per harness so a vendor-specific setting can never appear
 * as a generic cross-harness option.
 */
export interface HarnessConfigurationTarget {
  id: string;
  title: string;
  /**
   * `file` a config file to reveal, `native_command` a vendor command to run,
   * `api_key` a key Exec stores in the OS keychain, `sign_in` a vendor auth flow,
   * `executable_path` the binary to use, `integration` an optional vendor add-on.
   */
  kind: 'file' | 'native_command' | 'api_key' | 'sign_in' | 'executable_path' | 'integration';
  description?: string;
  /** True when Exec has everything it needs for this target. */
  satisfied: boolean;
  /** User-safe detail. Never a command line, path secret, or credential. */
  detail?: string;
  /**
   * A host-only location for a file-backed setting.
   *
   * This crosses the Harness Host seam so Rust can open an adapter-declared
   * configuration file, but React must never use it as a pathname or display
   * it as an editable value. It is absent for every other target kind.
   */
  location?: string;
}

/** One harness as the Agents settings page and the composer see it. */
export interface HarnessInventoryItem {
  harnessId: HarnessId;
  displayName: string;
  tier: HarnessTier;
  /** Desktop-owned preference. The Harness Host omits it; Rust enriches inventory. */
  enabled?: boolean;
  /** Curated official installation page supplied by the audited pack registry. */
  installationUrl?: string;
  /** Whether the executable or SDK was found at all. */
  detected: boolean;
  /** Detected version, when the harness reports one. */
  version?: string;
  readiness: HarnessReadiness;
  /** User-safe reason when readiness is not `ready`. */
  readinessDetail?: string;
  capabilities: HarnessCapabilities;
  configuration: HarnessConfigurationTarget[];
  /** The adapter build that produced this item, for compatibility pinning. */
  adapterVersion: string;
  /** Models this harness advertises, empty when it exposes no catalog. */
  models: HarnessModel[];
}

/**
 * One reasoning-effort rung a model advertises.
 *
 * The id is a vendor-native string and is deliberately not an enum. Codex alone
 * currently ships six rungs across its catalog - `low`, `medium`, `high`,
 * `xhigh`, `max`, `ultra` - and adds them between releases. Any fixed union here
 * would silently truncate a model's ladder the first time a vendor extends it,
 * which is exactly the failure this replaced: a model with six rungs was shown
 * with four because the list was inferred from its name instead of read from
 * the harness.
 */
export interface HarnessModelEffort {
  /** Vendor-native effort value, passed back unchanged when a turn is sent. */
  id: string;
  /** The vendor's own one-line explanation, when it gives one. */
  description?: string;
}

/** One model a harness advertises. Always a vendor-native identifier. */
export interface HarnessModel {
  id: string;
  displayName: string;
  /** True when the harness would pick this model on its own. */
  isDefault: boolean;
  description?: string;
  /**
   * Effort rungs this model offers, ordered weakest first exactly as the
   * harness reported them.
   *
   * Absent or empty means this model has no effort dial, or that this harness
   * does not expose one. Both are the same fact for a caller: there is nothing
   * to choose, so nothing is offered. Never inferred from the model id.
   */
  efforts?: HarnessModelEffort[];
  /** The rung the harness would use on its own. Per model, not per vendor. */
  defaultEffort?: string;
}

/**
 * One command the active harness has declared executable through this seam.
 *
 * Terminal-only commands are reported with `executable: false` so the composer
 * can explain rather than pretend.
 */
export interface HarnessCommand {
  id: string;
  /** The literal native token, including its leading slash. */
  slash: string;
  title: string;
  description?: string;
  argumentHint?: string;
  executable: boolean;
}

/** The durable facts about one bound conversation. */
export interface HarnessBinding {
  /** Exec's conversation id from the durable ledger. */
  sessionId: string;
  threadId: string;
  harnessId: HarnessId;
  /** Vendor session id, null while creating or when the vendor has none. */
  nativeSessionId: string | null;
  modelId: string | null;
  worktreePath: string;
  adapterVersion: string;
  /** Monotonic in this Host process for reconnect isolation. */
  bindingGeneration: number;
  phase: SessionPhase;
}

// --- host -> harness host ----------------------------------------------------

/**
 * `hello` — the host's first line. The Harness Host compares `v` with
 * {@link HARNESS_PROTOCOL_VERSION} and answers `ready`, or `fatal` and exits.
 */
export interface HarnessHelloMsg {
  t: 'hello';
  v: number;
}

/** `shutdown` — stop accepting work, close every adapter session, then exit. */
export interface HarnessShutdownMsg {
  t: 'shutdown';
}

/** `request` — one correlated operation. Exactly one `response` must follow. */
export interface HarnessRequestMsg {
  t: 'request';
  /** Correlation id chosen by the host. Unique for the process lifetime. */
  id: string;
  payload: HarnessRequest;
}

/** Re-read detection state for one harness, or all of them. */
export interface InventoryRefreshRequest {
  op: 'inventory.refresh';
  harnessId?: HarnessId;
}

/** Lazily read one selected harness's native model catalog. */
export interface ModelsListRequest {
  op: 'models.list';
  harnessId: HarnessId;
  threadId: string;
  worktreePath: string;
}

/**
 * Create a native session for an already-committed ledger conversation.
 *
 * `worktreePath` is validated by Rust before this is sent. The Harness Host
 * treats it as the only directory the harness may run in.
 */
export interface SessionCreateRequest {
  op: 'session.create';
  sessionId: string;
  threadId: string;
  harnessId: HarnessId;
  worktreePath: string;
  modelId?: string;
  /** Persisted per conversation. V2 is selected only by an independent release gate. */
  transcriptProtocol?: 'v1' | 'v2';
  /** `tool_free_output`: a short-lived writer with no model tools. `canvas_scoped`: a Canvas turn with only that canvas's tools. Create only. */
  sessionMode?: 'tool_free_output' | 'canvas_scoped';
  /** Native file mutation policy (`read_only` for read-only workers, `mutating` for mutating workers). */
  filePolicy?: HarnessFilePolicy;
  /** The plan folder of a Plan-mode chat, validated again before use. */
  planningEnvironment?: PlanningEnvironment;
  /**
   * This conversation's Exec tools capability, for the child's environment only.
   * Never stored, logged, or sent back, and not part of a resume.
   */
  mcpToken?: string;
  /** Private native-approved tools snapshot. Never returned, persisted, or logged by Core. */
  customMcpConfig?: string;
}

/** Where a Plan-mode agent writes its plan. */
export interface PlanningEnvironment {
  /** Absolute `.exec/plans/EXE-<n>-<slug>` directory inside the chat's worktree. */
  directory: string;
}

/** Reattach to a vendor session recorded in the ledger. */
export interface SessionResumeRequest {
  op: 'session.resume';
  sessionId: string;
  threadId: string;
  harnessId: HarnessId;
  worktreePath: string;
  nativeSessionId: string;
  modelId?: string;
  /** Must equal the protocol persisted when this conversation was created. */
  transcriptProtocol?: 'v1' | 'v2';
  /** Native file mutation policy preserved across session resume. */
  filePolicy?: HarnessFilePolicy;
  /**
   * A freshly issued Exec tools capability for this attachment, for the child's environment only.
   *
   * A capability is never stored, so a reattached process cannot recover the one it had. Without
   * a new one it would hold no Exec tools. Resume never carries a Canvas or tool-free session mode.
   */
  mcpToken?: string;
  /** Present again on resume so a recovered Plan-mode chat keeps its plan folder. */
  planningEnvironment?: PlanningEnvironment;
  /** Private native-approved tools snapshot, refreshed at native admission. */
  customMcpConfig?: string;
}

/**
 * Send the user's exact task text.
 *
 * `text` is passed through byte for byte. There is no prompt assembly, no memory
 * injection, and no rewriting anywhere in this seam.
 */
export interface SessionSendRequest {
  op: 'session.send';
  sessionId: string;
  /** Exec-owned durable turn created atomically before native dispatch. */
  execTurnId: string;
  text: string;
  /**
   * Vendor-native reasoning effort for this turn.
   *
   * Carried per turn rather than per session because that is what the vendor
   * protocol offers and what the product needs: the effort control sits in the
   * composer beside the model, so raising it has to affect the next message
   * rather than only the next conversation.
   *
   * Absent means "whatever this model already uses". An adapter whose harness
   * has no such concept ignores it.
   */
  effort?: string;
}

/** Execute one native command the adapter previously declared executable. */
export interface SessionInvokeCommandRequest {
  op: 'session.invoke_command';
  sessionId: string;
  /** Exec-owned durable turn created atomically before native dispatch. */
  execTurnId: string;
  commandId: string;
  /** The native token selected from the host-declared command list. */
  commandSlash: string;
  argumentText?: string;
}

/** Answer a native approval request or question, keyed by its native id. */
export interface SessionRespondRequest {
  op: 'session.respond';
  sessionId: string;
  nativeRequestId: string;
  /** Bounded, adapter-specific answer. Validated by the adapter. */
  response: Record<string, unknown>;
}

/** Interrupt the in-flight turn. Only sent when `capabilities.interrupt`. */
export interface SessionInterruptRequest {
  op: 'session.interrupt';
  sessionId: string;
}

/** Ask a proven adapter to project authoritative native history for one Exec turn. */
export interface SessionReconcileRequest {
  op: 'session.reconcile';
  sessionId: string;
  execTurnId: string;
  /** Exact native turn persisted for this Exec turn; never guessed from latest history. */
  nativeTurnId?: string;
  reason: 'host_restart' | 'missing_output' | 'pressure';
}

/** Close the native session. Idempotent. */
export interface SessionCloseRequest {
  op: 'session.close';
  sessionId: string;
}

/** Read the completed assistant text of a tool-free writer turn before close. */
export interface SessionOutputRequest {
  op: 'session.output.get';
  sessionId: string;
}

/**
 * Inject a mid-turn or boundary-queued message into an open session (`O4.1`).
 *
 * `text` is passed through byte for byte. When `expectedTurnId` is supplied,
 * the adapter verifies that the active turn matches before injecting.
 */
export interface SessionInjectRequest {
  op: 'session.inject';
  sessionId: string;
  text: string;
  expectedTurnId?: string;
  interrupt?: boolean;
  messageId?: string;
}

/**
 * Re-check one configuration target's health.
 *
 * Opening a file, running a vendor sign-in, or revealing a path is the *host's*
 * job, not the Harness Host's; this only reports state.
 */
export interface ConfigurationProbeRequest {
  op: 'configuration.probe';
  harnessId: HarnessId;
  targetId: string;
}

export type HarnessRequest =
  | InventoryRefreshRequest
  | ModelsListRequest
  | SessionCreateRequest
  | SessionResumeRequest
  | SessionSendRequest
  | SessionInvokeCommandRequest
  | SessionRespondRequest
  | SessionInterruptRequest
  | SessionReconcileRequest
  | SessionCloseRequest
  | SessionOutputRequest
  | SessionInjectRequest
  | ConfigurationProbeRequest;

/** Rust's correlated reply to a Host-owned local artifact operation. */
export interface HarnessContentResponseMsg {
  t: 'content_response';
  id: string;
  ok: boolean;
  payload?: HarnessContentResponse;
  error?: HarnessFailure;
}

export type HostToHarnessHost =
  | HarnessHelloMsg
  | HarnessShutdownMsg
  | HarnessRequestMsg
  | HarnessContentResponseMsg;

// --- harness host -> host ----------------------------------------------------

/** `ready` — the Harness Host booted and agrees on the protocol version. */
export interface HarnessReadyMsg {
  t: 'ready';
  v: number;
  /** Build identifier of the Harness Host itself, for diagnostics. */
  hostVersion: string;
  /** Packs compiled into this build, whether or not they are installed. */
  packs: string[];
}

/** `fatal` — unrecoverable boot failure or version mismatch; the process exits. */
export interface HarnessFatalMsg {
  t: 'fatal';
  message: string;
}

export interface ContentOpenRequest {
  op: 'content.open';
  sessionId: string;
  bindingGeneration: number;
  execTurnId: string;
  ownerCanonicalKey: string;
  artifactStreamKey: string;
  blockKey: string;
  ordinal: number;
  contentModelVersion: number;
  semanticType: string;
  label?: string;
  revision: number;
  mediaType: string;
  relation?: string;
  maximumBytes: number;
}

export interface ContentCloseRequest {
  op: 'content.close';
  sessionId: string;
  bindingGeneration: number;
  execTurnId: string;
  artifactStreamKey: string;
  capabilityToken: string;
  byteCount: number;
  sha256: string;
}

export interface ContentAbortRequest {
  op: 'content.abort';
  sessionId: string;
  bindingGeneration: number;
  execTurnId: string;
  artifactStreamKey: string;
  capabilityToken: string;
}

export type HarnessContentRequest =
  | ContentOpenRequest
  | ContentCloseRequest
  | ContentAbortRequest;

/** Host-owned reverse request. Bulk bytes never enter this frame. */
export interface HarnessContentRequestMsg {
  t: 'content_request';
  id: string;
  payload: HarnessContentRequest;
}

/**
 * Why an operation failed, in a form the host can act on.
 *
 * `retryable` drives whether the UI offers a retry. `message` is user-safe:
 * no command lines, credentials, or absolute vendor paths.
 */
export interface HarnessFailure {
  code:
    | 'unknown_harness'
    | 'not_installed'
    | 'needs_sign_in'
    | 'incompatible_version'
    | 'unknown_session'
    | 'unsupported_capability'
    | 'invalid_request'
    | 'capacity_exhausted'
    | 'native_protocol_error'
    | 'timeout'
    | 'internal_error';
  message: string;
  retryable: boolean;
}

/** `response` — the correlated reply to exactly one `request`. */
export interface HarnessResponseMsg {
  t: 'response';
  id: string;
  ok: boolean;
  /** Present when `ok` is true. */
  payload?: HarnessResponse;
  /** Present when `ok` is false. */
  error?: HarnessFailure;
}

/** Result of `inventory.refresh`. */
export interface InventoryResult {
  op: 'inventory.refresh';
  items: HarnessInventoryItem[];
}

/** Result of `models.list`. Empty means the harness exposes no selectable catalog. */
export interface ModelsListResult {
  op: 'models.list';
  harnessId: HarnessId;
  models: HarnessModel[];
}

/**
 * Result of `session.create` or `session.resume`.
 *
 * The binding is only committed as ready once this arrives, so the UI can never
 * show a live session that has no native counterpart.
 */
export interface SessionReadyResult {
  op: 'session.ready';
  /** True only when the current Host epoch already owned this attachment. */
  reused: boolean;
  binding: HarnessBinding;
  capabilities: HarnessCapabilities;
  models: HarnessModel[];
  commands: HarnessCommand[];
}

/** Result of an operation whose only outcome is acceptance. */
export interface AcknowledgedResult {
  op: 'acknowledged';
  sessionId?: string;
}

/** Bounded authoritative text from one successfully completed writer turn. */
export interface SessionOutputResult {
  op: 'session.output';
  sessionId: string;
  text: string;
}

/** Result of `session.inject` (`O4.1`). */
export interface SessionInjectedResult {
  op: 'session.injected';
  sessionId: string;
  injected: boolean;
  delivered?: boolean;
  reason?: SessionInjectFailReason;
}

/** Result of `configuration.probe`. */
export interface ConfigurationProbeResult {
  op: 'configuration.probe';
  harnessId: HarnessId;
  target: HarnessConfigurationTarget;
}

export interface ContentGrantResult {
  op: 'content.grant';
  sessionId: string;
  artifactStreamKey: string;
  stagingPath: string;
  capabilityToken: string;
  maximumBytes: number;
  expiresAt: number;
}

export interface ContentFinalizedResult {
  op: 'content.finalized';
  sessionId: string;
  artifactStreamKey: string;
  artifactId?: string;
  byteCount: number;
  complete: boolean;
}

export type HarnessContentResponse = ContentGrantResult | ContentFinalizedResult;

export type HarnessResponse =
  | InventoryResult
  | ModelsListResult
  | SessionReadyResult
  | AcknowledgedResult
  | SessionOutputResult
  | SessionInjectedResult
  | ConfigurationProbeResult;

/**
 * One streamed fact about a session or the host.
 *
 * `sequence` is monotonic within `sessionId`, or within the host scope when
 * `sessionId` is null. `detail` is bounded and redacted; it exists for support,
 * not for reconstructing a vendor transcript.
 */
export interface HarnessEventEnvelope {
  /**
   * Stable identity for this event. When the vendor supplies one it is used
   * verbatim; otherwise the adapter supplies a stable fingerprint. The ledger
   * deduplicates on it, which is what makes replay after a restart safe.
   */
  eventId: string;
  sessionId: string | null;
  /** Required for session-owned frames and absent for host-scoped frames. */
  bindingGeneration?: number;
  /** Exact Exec turn owner for turn-scoped events. */
  execTurnId?: string;
  sequence: number;
  /** Unix milliseconds when the adapter observed the event. */
  at: number;
  /**
   * Host-enriched canonical runtime projection. Optional while legacy clients
   * and replays remain on the established `event` payload.
   * This is durable operational data and must never be rendered as transcript UI.
   */
  runtime?: HarnessRuntimeEvent;
  event: HarnessEvent;
}

/** `event` — an unsolicited notification. Never a reply to a request. */
export interface HarnessEventMsg {
  t: 'event';
  envelope: HarnessEventEnvelope;
}

/** Incremental assistant text. Deltas are appended in `sequence` order. */
export interface MessageDeltaEvent {
  kind: 'message_delta';
  /** Native item id, so deltas of concurrent items never interleave wrongly. */
  itemId: string;
  text: string;
}

/**
 * Incremental reasoning ("thinking") text, appended in `sequence` order. Transient: the
 * durable `item_upsert` with semantic type `assistant.reasoning` and the same `itemId` as its
 * `nativeItemId` is authoritative. Never assistant answer text.
 */
export interface ReasoningDeltaEvent {
  kind: 'reasoning_delta';
  /** Native item id, so deltas of concurrent items never interleave wrongly. */
  itemId: string;
  text: string;
}

/** A completed assistant message. Authoritative over any accumulated deltas. */
export interface MessageCompletedEvent {
  kind: 'message_completed';
  itemId: string;
  text: string;
}

export type HarnessSafeTarget =
  | { kind: 'file'; path: string }
  | { kind: 'url'; url: string }
  | { kind: 'source'; path: string; line: number; column?: number }
  | { kind: 'unavailable' };

export type HarnessContentBlockStorageV1 =
  | { kind: 'inline_text'; text: string }
  | { kind: 'inline_json'; value: unknown }
  | { kind: 'artifact'; artifactStreamKey: string }
  | { kind: 'reference'; target: HarnessSafeTarget };

/** One complete bounded block snapshot inside an item revision. */
export interface HarnessContentBlockV1 {
  contentModelVersion: 1;
  blockKey: string;
  ordinal: number;
  revision: number;
  semanticType: string;
  relation?: string;
  label?: string;
  mediaType?: string;
  complete: boolean;
  storage: HarnessContentBlockStorageV1;
  metadata?: Record<string, unknown>;
}

/**
 * One complete current-state mutation for a logical transcript item.
 * Stable identity and monotonic revision replace event-shaped history.
 */
export interface ItemUpsertEvent {
  kind: 'item_upsert';
  canonicalKey: string;
  nativeItemId?: string;
  parentCanonicalKey?: string;
  revision: number;
  semanticType: string;
  title?: string;
  normalizedStatus: 'working' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  nativeStatus?: string;
  blocks: HarnessContentBlockV1[];
  recovered?: boolean;
}

/**
 * Something the harness did, in its own vocabulary.
 *
 * `label` is the harness's own words. Exec does not translate one harness's tool
 * name into another's.
 */
export interface ActivityEvent {
  kind: 'activity';
  itemId: string;
  label: string;
  status: 'started' | 'succeeded' | 'failed' | 'cancelled';
  /** Bounded, redacted detail for the activity row. */
  detail?: string;
}

/** The harness is asking permission. Answer with `session.respond`. */
export interface ApprovalRequestEvent {
  kind: 'approval_request';
  nativeRequestId: string;
  title: string;
  /** Bounded description of what would happen. Never a raw command line. */
  summary: string;
  /** Options exactly as the harness offers them. */
  options: HarnessApprovalOption[];
}

export interface HarnessApprovalOption {
  id: string;
  label: string;
  /** True when choosing this option lets the harness proceed. */
  allows: boolean;
}

/** The harness is asking a free-form question. Answer with `session.respond`. */
export interface QuestionEvent {
  kind: 'question';
  nativeRequestId: string
  prompt: string;
  /** Suggested answers when the harness offers them. */
  choices?: string[];
}

/** The native scope a harness used when it measured usage. */
export type UsageScope = 'turn' | 'thread';

/**
 * Whether a usage report is new work or a running counter.
 * Consumers must replace a prior `cumulative` report for the same scope rather
 * than add it to their ledger. This keeps live thread counters from inflating
 * project totals when a harness reports progress more than once in one turn.
 */
export type UsageAggregation = 'incremental' | 'cumulative';

/**
 * The confidence a harness assigns to a reported USD amount.
 * `harness_estimated` is deliberately distinct from reconciled provider
 * billing. Exec never upgrades an estimate to a billed amount.
 */
export type UsageCostSource = 'harness_reported' | 'harness_estimated';

/**
 * Token or cost accounting the harness reported. Never inferred by Exec.
 * USD values use integer microdollars so totals remain exact across persistence
 * and aggregation. A missing field is unknown, never zero.
 */
export interface UsageEvent {
  kind: 'usage';
  /** The vendor scope these counters describe. */
  scope?: UsageScope;
  /** Whether these values are a delta or a running counter for `scope`. */
  aggregation?: UsageAggregation;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  reasoningOutputTokens?: number;
  totalTokens?: number;
  /** The confidence of every USD field in this event. */
  costSource?: UsageCostSource;
  inputCostUsdMicros?: number;
  outputCostUsdMicros?: number;
  cachedReadCostUsdMicros?: number;
  cachedWriteCostUsdMicros?: number;
  totalCostUsdMicros?: number;
}

/** A recoverable or terminal failure inside a session. */
export interface SessionErrorEvent {
  kind: 'error';
  failure: HarnessFailure;
}

/** The session's lifecycle changed. */
export interface PhaseChangedEvent {
  kind: 'phase_changed';
  phase: SessionPhase;
}

/** The turn boundary the harness reports, used to open and close a ledger turn. */
export interface TurnEvent {
  kind: 'turn';
  /** Native turn identity, so a resumed session does not double-count a turn. */
  nativeTurnId: string;
  status: 'started' | 'completed' | 'interrupted' | 'failed' | 'cancelled';
}

/** The executable command list changed, for example after a plugin loaded. */
export interface CommandsChangedEvent {
  kind: 'commands_changed';
  commands: HarnessCommand[];
}

/** The advertised model catalog changed. */
export interface ModelsChangedEvent {
  kind: 'models_changed';
  models: HarnessModel[];
}

/** Detection, readiness, or configuration state changed for one or more harnesses. */
export interface InventoryChangedEvent {
  kind: 'inventory_changed';
  items: HarnessInventoryItem[];
}

export type HarnessEvent =
  | MessageDeltaEvent
  | MessageCompletedEvent
  | ItemUpsertEvent
  | ActivityEvent
  | ApprovalRequestEvent
  | QuestionEvent
  | UsageEvent
  | SessionErrorEvent
  | PhaseChangedEvent
  | TurnEvent
  | CommandsChangedEvent
  | ModelsChangedEvent
  | InventoryChangedEvent
  // Last on purpose: Rust decodes this union untagged, first match wins, and this has the shape
  // of MessageDeltaEvent. Earlier, it would capture every message delta.
  | ReasoningDeltaEvent;

export type HarnessHostToHost =
  | HarnessReadyMsg
  | HarnessFatalMsg
  | HarnessResponseMsg
  | HarnessEventMsg
  | HarnessContentRequestMsg;

/**
 * The generated contract root. Both directions in one type so a single schema,
 * a single hash, and a single version cover the whole seam.
 */
export interface HarnessProtocolSchema {
  hostToHarnessHost: HostToHarnessHost;
  harnessHostToHost: HarnessHostToHost;
}

export { HARNESS_PROTOCOL_VERSION } from './protocol.generated.js';
