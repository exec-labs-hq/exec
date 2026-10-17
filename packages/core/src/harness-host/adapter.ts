/**
 * The contract every harness pack implements.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T2/T3).
 *
 * Deliberately small and capability-first. An adapter declines an operation by
 * *not declaring the capability*, never by faking it: there is no fallback that
 * turns an unavailable feature into a shell command, a generic prompt, or scraped
 * terminal output. A capability Exec cannot honestly deliver is absent from the
 * UI, and that is the point.
 *
 * What an adapter must never do:
 *
 * - call a model, rewrite the user's text, or choose a model on the user's behalf,
 * - run outside the `worktreePath` the host validated,
 * - detach a child process from the process group it was started in,
 * - put a credential, command line, or local port into an event.
 */

import type {
  HarnessCapabilities,
  HarnessCommand,
  HarnessConfigurationTarget,
  HarnessEvent,
  HarnessId,
  HarnessInventoryItem,
  HarnessModel,
} from './protocol.js';
import type { HarnessRuntimeEventDraft } from './runtimeEvent.js';

/** One live native session, from the adapter's point of view. */
export interface AdapterSession {
  /** Exec's conversation id. The adapter uses it only for correlation. */
  readonly sessionId: string;
  /** Host-issued generation that makes callbacks from an old binding rejectable. */
  readonly bindingGeneration: number;
  /** Vendor session id, once the vendor has issued one. */
  nativeSessionId: string | null;
  /** The only directory this session may work in. */
  readonly worktreePath: string;
  readonly modelId: string | null;
  readonly transcriptProtocol?: 'v1' | 'v2';
}

export interface DetectRequest {
  /** Explicit executable the user chose, when they chose one. */
  readonly executablePath?: string;
}

export interface CreateSessionRequest {
  readonly sessionId: string;
  readonly bindingGeneration: number;
  readonly threadId: string;
  readonly worktreePath: string;
  readonly modelId?: string;
  readonly transcriptProtocol?: 'v1' | 'v2';
  readonly sessionMode?: 'tool_free_output' | 'canvas_scoped';
  /** Fixed daemon-issued process controls. Never an arbitrary environment map. */
  readonly delegationEnvironment?: WorkerDelegationEnvironment;
  /** The plan folder of a Plan-mode chat. Independent of any delegation. */
  readonly planningEnvironment?: PlanningEnvironment;
  /** The conversation's Exec tools capability. Reaches only the Exec MCP stub's environment. */
  readonly mcpToken?: string;
}

/** Where a Plan-mode agent writes its plan. Only `EXEC_PLANNING_DIR` derives from it. */
export interface PlanningEnvironment {
  readonly directory: string;
}

export interface WorkerDelegationEnvironment {
  readonly capability: string;
  readonly daemonEndpoint: string;
  readonly execctlDirectory?: string;
  /** Absolute worker folder containing the outbox and inbox for file control. */
  readonly runDir?: string;
  /** File-control run identity. Present with all other file-control fields. */
  readonly runId?: string;
  /** File-control worker identity. Present with all other file-control fields. */
  readonly workerId?: string;
  /** File-control attempt generation. Present with all other file-control fields. */
  readonly generation?: number;
  /**
   * Present only for a delegated worker chat, absent for a chat a person
   * opened. A pack needs the difference: a worker is told how to report back,
   * an orchestrator is told how to delegate.
   */
  readonly worker?: WorkerDelegationIdentity;
}

export interface WorkerDelegationIdentity {
  readonly workerId: string;
  readonly generation: number;
}

export interface ResumeSessionRequest extends CreateSessionRequest {
  readonly nativeSessionId: string;
}

/** Everything the host needs to publish a ready session to the renderer. */
export interface AdapterSessionReady {
  readonly session: AdapterSession;
  readonly capabilities: HarnessCapabilities;
  readonly models: HarnessModel[];
  readonly commands: HarnessCommand[];
}

/**
 * How an adapter reports something that happened.
 *
 * The adapter supplies `eventId`. When the vendor protocol has a stable event
 * identity, use it verbatim; otherwise derive a stable fingerprint. The ledger
 * deduplicates on this value, so an unstable id silently duplicates history after
 * a resume.
 */
export interface AdapterEvent {
  readonly eventId: string;
  /** The binding that owned the native callback which produced this event. */
  readonly bindingGeneration: number;
  /**
   * A confirmed terminal loss of the native binding, never a recoverable
   * vendor error. The Host synthesizes the turn terminal after publishing this
   * event, so adapters do not own the lifecycle guarantee.
   */
  readonly bindingExit?: 'process_exit' | 'stream_error' | 'idle_return';
  /**
   * Exact durable turn for recovery or accepted late output.
   *
   * Live adapters normally omit this and let the Host attach the active turn.
   * A reconciler has no active dispatch, so it must carry the requested turn
   * explicitly instead of relying on mutable session state.
   */
  readonly execTurnId?: string;
  /** Optional native canonical projection. Host-owned identity and time are attached at emission. */
  readonly runtime?: HarnessRuntimeEventDraft;
  readonly event: HarnessEvent;
}

export type AdapterEventSink = (sessionId: string | null, event: AdapterEvent) => void;

/**
 * Flow-controlled transcript sink used by V2 mappings.
 *
 * Durable producers must await the returned promise before advancing their
 * native source. Coalesced state is newest-value-wins, while transient hints
 * are explicitly best effort. The legacy callable sink remains only for V1
 * mappings until each harness passes its independent V2 conformance gate.
 */
export interface FlowControlledAdapterEventSink {
  emitDurable(sessionId: string, event: AdapterEvent): Promise<void>;
  emitCoalesced(sessionId: string | null, event: AdapterEvent): void;
  /**
   * Hand over one visible text fragment.
   *
   * The pack does not learn whether the pipe took it, because the pack must not
   * act on that: the host holds a refused fragment and delivers it in order once
   * the pipe frees up, and orders any durable completion behind it.
   */
  tryEmitTransient(sessionId: string | null, event: AdapterEvent): boolean;
  whenIdle?(): Promise<void>;
}

export interface TurnDispatchContext {
  /** Exact durable Exec turn that owns native output from this dispatch. */
  readonly execTurnId: string;
  /**
   * Vendor-native reasoning effort chosen for this turn, when the model has a
   * dial and the person moved it.
   *
   * Passed through unchanged, because the value came from the harness in the
   * first place. An adapter whose harness has no such concept ignores it rather
   * than translating it into something it invented.
   */
  readonly effort?: string;
}

export interface HarnessAdapter {
  readonly harnessId: HarnessId;
  /** Build identity of this adapter, recorded on every binding for pinning. */
  readonly adapterVersion: string;
  readonly supportedTranscriptProtocols?: readonly ('v1' | 'v2')[];
  /**
   * True when this adapter can run a private lesson writer: no Exec tools, no
   * persisted history, and nothing it does is trusted. Where the vendor offers
   * a switch that disables tools, the adapter uses it. Where it does not, the
   * prompt forbids tools and Harness Host fails closed: any tool activity,
   * approval or question during the turn discards the answer
   * (`RestrictedOutput`), so a tool that ran can never be what is stored.
   */
  readonly supportsToolFreeOutput?: true;
  /** Is it installed, signed in, and version-compatible? Never throws. */
  detect(request: DetectRequest): Promise<HarnessInventoryItem>;

  create(request: CreateSessionRequest): Promise<AdapterSessionReady>;
  resume(request: ResumeSessionRequest): Promise<AdapterSessionReady>;

  /**
   * Called immediately after Harness Host commits a newly created or resumed
   * session to its routing table.
   *
   * Structured agents may publish startup notifications while `create` is
   * still resolving.  Packs that receive such notifications buffer them until
   * this hook, preventing a valid command or activity event from being
   * mistaken for a stale event and dropped by the host.
   */
  bound?(session: AdapterSession): void;

  /** Send the user's exact text. No assembly, no rewriting. */
  send(
    session: AdapterSession,
    exactText: string,
    context?: TurnDispatchContext,
  ): Promise<void>;

  invokeCommand(
    session: AdapterSession,
    command: HarnessCommand,
    argumentText?: string,
    context?: TurnDispatchContext,
  ): Promise<void>;

  respond(
    session: AdapterSession,
    nativeRequestId: string,
    response: Record<string, unknown>,
  ): Promise<void>;

  interrupt(session: AdapterSession): Promise<void>;

  /** Project bounded authoritative native history through the normal event sink. */
  reconcile?(
    session: AdapterSession,
    execTurnId: string,
    reason: 'host_restart' | 'missing_output' | 'pressure',
    nativeTurnId?: string,
  ): Promise<void>;

  /** Release native resources. Must be safe to call twice. */
  close(session: AdapterSession): Promise<void>;

  /** Re-check one configuration target. */
  probeConfiguration(targetId: string): Promise<HarnessConfigurationTarget>;
}

/**
 * A failure an adapter raises when it cannot honour a request.
 *
 * Carrying the protocol's own failure code means the host never has to guess how
 * to describe a vendor problem, and the renderer never sees an internal string.
 */
export class AdapterError extends Error {
  constructor(
    readonly code:
      | 'unknown_harness'
      | 'not_installed'
      | 'needs_sign_in'
      | 'incompatible_version'
      | 'unknown_session'
      | 'unsupported_capability'
      | 'invalid_request'
      | 'native_protocol_error'
      | 'timeout'
      | 'internal_error',
    /** User-safe message. No command lines, credentials, or vendor paths. */
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'AdapterError';
  }
}


/** An admitted startup failed while its exact native cleanup remains owned. */
export class AdapterStartupCleanupError extends AdapterError {
  readonly cleanupSession!: AdapterSession;
  readonly cleanupAttempt!: Promise<void>;

  constructor(message: string, cleanupSession: AdapterSession, cleanupAttempt: Promise<void>) {
    super('native_protocol_error', message, true);
    Object.defineProperties(this, {
      cleanupSession: { value: cleanupSession, enumerable: false },
      cleanupAttempt: { value: cleanupAttempt, enumerable: false },
    });
  }
}
