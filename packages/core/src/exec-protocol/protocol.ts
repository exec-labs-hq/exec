/**
 * The transport contract for the future execd daemon.
 *
 * This file is the TypeScript-authored source of truth for the envelope,
 * stream state machine, typed terminal errors, and operation vocabulary.
 * The operation names are mechanically derived from the current Tauri command
 * adapters until M5 removes those adapters from the domain path.
 *
 * This is a declaration-only M2 contract.
 * It does not open a socket, choose a Principal, or assert an Actor.
 * The authenticated connection establishes Principal and a signed delegation
 * capability establishes Actor in M6 and M8 respectively.
 */

export { EXEC_PROTOCOL_VERSION } from './protocol.generated.js';
export type { CoreEventName } from './event-manifest.generated.js';
export type {
  CoreOperationName,
  StreamOperationName,
  UnaryOperationName,
} from './operation-manifest.generated.js';
export { CORE_EVENT_MANIFEST } from './event-manifest.generated.js';
export { CORE_OPERATION_MANIFEST } from './operation-manifest.generated.js';

import type { CoreEventName } from './event-manifest.generated.js';
import type { StreamOperationName, UnaryOperationName } from './operation-manifest.generated.js';

/**
 * JSON values carried in daemon operation payloads.
 *
 * Object fields use snake_case. This is the daemon's public request dialect,
 * shared by the desktop renderer, native router, and `execctl`.
 */
export type ProtocolValue =
  | boolean
  | number
  | string
  | null
  | readonly ProtocolValue[]
  | { readonly [key: string]: ProtocolValue };

/** Stable terminal failures. Transport and callers branch on code, never prose. */
export type TerminalErrorCode =
  | 'cancelled'
  | 'conflict'
  | 'deadline_exceeded'
  | 'duplicate_request'
  | 'invalid_frame'
  | 'not_found'
  | 'queue_overflow'
  | 'resume_unavailable'
  | 'unavailable'
  | 'unauthorized'
  | 'unsupported_operation'
  | 'unsupported_version';

export interface TerminalError {
  code: TerminalErrorCode;
  retryable: boolean;
  /** Bounded, documented machine context. Never user-facing or arbitrary error prose. */
  detail?: { readonly [key: string]: ProtocolValue };
}

/** A unary operation named by the generated inventory. */
export interface UnaryOperation {
  name: UnaryOperationName;
  /** Existing adapter request fields. M5 makes each operation payload concrete. */
  payload: ProtocolValue;
}

/** Lane A request. Identity comes from the authenticated connection, not this body. */
export interface UnaryRequest {
  t: 'request';
  correlation_id: string;
  version: number;
  /** A bounded receive-side budget in milliseconds, never a wall-clock timestamp. */
  deadline_ms: number;
  idempotency_key: string;
  operation: UnaryOperation;
}

export interface UnarySuccess {
  t: 'response';
  correlation_id: string;
  result: ProtocolValue;
}

export interface UnaryFailure {
  t: 'response';
  correlation_id: string;
  error: TerminalError;
}

export type UnaryResponse = UnarySuccess | UnaryFailure;

export type DeliveryClass = 'durable_state' | 'owner_stream' | 'lossy_telemetry';

/** The first Lane B frame. It proves version compatibility before admission. */
export interface StreamHello {
  t: 'hello';
  version: number;
  connection_id: string;
}

export interface StreamHelloAck {
  t: 'hello_ack';
  version: number;
  connection_id: string;
}

/** A connection cannot send requests after a rejected version negotiation. */
export interface StreamHelloRejected {
  t: 'hello_rejected';
  error: TerminalError;
}

/** A stream operation is admitted only after a successful Lane B handshake. */
export interface StreamRequest {
  t: 'stream_request';
  request_id: string;
  operation: StreamOperationName;
  payload: ProtocolValue;
}

/** Cancel is idempotent and resolves as a terminal response to the request id. */
export interface StreamCancel {
  t: 'cancel';
  request_id: string;
}

/** Attach to one server-authorized subscription. A cursor is opaque to the client. */
export interface StreamSubscribe {
  t: 'subscribe';
  subscription_id: string;
  cursor?: string;
}

export interface StreamSubscribed {
  t: 'subscribed';
  subscription_id: string;
  delivery: DeliveryClass;
  resumable: boolean;
  /** True only for durable-state subscriptions, which send exactly one snapshot before deltas. */
  snapshot_required: boolean;
}

/** Resume is valid only when the event's delivery class has retained backing data. */
export interface StreamResume {
  t: 'resume';
  subscription_id: string;
  cursor: string;
}

/** The authoritative state sent before durable-state deltas after each attach. */
export interface StreamSnapshot {
  t: 'snapshot';
  subscription_id: string;
  /** Unsigned 64-bit decimal text. Consumers compare it but never parse it as a JS number. */
  sequence: string;
  name: CoreEventName;
  payload: ProtocolValue;
  cursor?: string;
}

export interface StreamEvent {
  t: 'event';
  subscription_id: string;
  /** Unsigned 64-bit decimal text. Consumers compare it but never parse it as a JS number. */
  sequence: string;
  delivery: DeliveryClass;
  name: CoreEventName;
  payload: ProtocolValue;
  cursor?: string;
}

export interface StreamTerminalSuccess {
  t: 'stream_terminal';
  request_id: string;
  result: ProtocolValue;
}

export interface StreamTerminalFailure {
  t: 'stream_terminal';
  request_id: string;
  error: TerminalError;
}

export type StreamTerminal = StreamTerminalSuccess | StreamTerminalFailure;
export type StreamClientFrame = StreamHello | StreamRequest | StreamCancel | StreamSubscribe | StreamResume;
export type StreamServerFrame =
  | StreamHelloAck
  | StreamHelloRejected
  | StreamSubscribed
  | StreamSnapshot
  | StreamEvent
  | StreamTerminal;

/**
 * Signed on-disk control-plane request.
 *
 * This contract is deliberately adjacent to, but not part of, either socket
 * lane. The file channel carries the same closed unary operation vocabulary
 * after execctl has authenticated its claimed worker identity.
 */
export interface FileControlRequest {
  schema: 'exec.request/1';
  id: string;
  run: string;
  worker: string;
  generation: number;
  op: UnaryOperationName;
  args: ProtocolValue;
  createdAt: string;
  nonce: string;
  /** Base64url without padding of the request HMAC. */
  sig: string;
}

export interface FileControlReplySuccess {
  schema: 'exec.reply/1';
  id: string;
  ok: true;
  result: ProtocolValue;
}

export interface FileControlReplyFailure {
  schema: 'exec.reply/1';
  id: string;
  ok: false;
  error: FileControlError;
}

export type FileControlReply = FileControlReplySuccess | FileControlReplyFailure;

/** A stable, concise denial or execution failure returned through the inbox. */
export interface FileControlError {
  code: string;
  message: string;
}

export type FileControlWorkerState =
  | 'starting'
  | 'queued'
  | 'working'
  | 'needs_parent'
  | 'quiet'
  | 'ready'
  | 'stopped'
  | 'failed'
  | 'unknown';

/** Disposable worker-door snapshot mirrored into the durable worker view. */
export interface FileControlWorkerStatus {
  schema: 'exec.worker.status/1';
  workerId: string;
  generation: number;
  updatedAt: string;
  state: FileControlWorkerState;
  headline: string;
  detail?: { readonly [key: string]: ProtocolValue };
}

/** Append-only disposable worker event. */
export interface FileControlWorkerEvent {
  schema: 'exec.worker.event/1';
  seq: number;
  kind: string;
  at: string;
  text: string;
}

export interface FileControlPlaneSchema {
  request: FileControlRequest;
  reply: FileControlReply;
  status: FileControlWorkerStatus;
  event: FileControlWorkerEvent;
}

/** Code-generation root. Lane A and Lane B share this single schema. */
export interface ExecProtocolSchema {
  lane_a: {
    request: UnaryRequest;
    response: UnaryResponse;
  };
  lane_b: {
    client_to_server: StreamClientFrame;
    server_to_client: StreamServerFrame;
  };
  /** Versioned file-envelope types. Not a socket frame. */
  file_control_plane: FileControlPlaneSchema;
}
