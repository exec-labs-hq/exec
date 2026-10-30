/**
 * NDJSON codec for the Harness Host seam.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T2).
 *
 * The types in `protocol.ts` are erased at runtime, so this is where a line of
 * text becomes a trusted frame. It mirrors `harness_host/protocol.rs::decode` on
 * the Rust side: an unrecognised discriminant is a rejection, never a coercion
 * into whichever variant happens to fit.
 *
 * Both sides validate. The host does not trust the Harness Host's events, and the
 * Harness Host does not trust the host's requests -- not because either is
 * hostile, but because version skew during an upgrade is normal and must fail
 * loudly at the seam instead of quietly three layers in.
 */

import type {
  HarnessEvent,
  HarnessFailure,
  HarnessHostToHost,
  HarnessRequest,
  HarnessResponse,
  HostToHarnessHost,
} from './protocol.js';
import {
  CANONICAL_RUNTIME_EVENT_TYPES,
  CANONICAL_RUNTIME_RAW_SOURCES,
  MAX_RUNTIME_RAW_BYTES,
  RUNTIME_RAW_METADATA_LIMIT,
  RUNTIME_RAW_VALUE_BYTES,
  type HarnessRuntimeEvent,
} from './runtimeEvent.js';

import { parseCustomMcpConfig } from './mcp/customMcpConfig.js';

export { HARNESS_PROTOCOL_VERSION } from './protocol.generated.js';

/** Largest single frame. Must match `MAX_FRAME_BYTES` in the Rust decoder. */
export const MAX_FRAME_BYTES = 512 * 1024;

/** Frame discriminants for each direction. */
const OUTBOUND_FRAMES = ['hello', 'shutdown', 'request', 'content_response'] as const;
const INBOUND_FRAMES = ['ready', 'fatal', 'response', 'event', 'content_request'] as const;

/** Nested union discriminants, checked because they have the same weakness. */
const REQUEST_OPS = [
  'inventory.refresh',
  'models.list',
  'session.create',
  'session.resume',
  'session.send',
  'session.inject',
  'session.invoke_command',
  'session.respond',
  'session.interrupt',
  'session.reconcile',
  'session.close',
  'session.output.get',
  'configuration.probe',
] as const;

const RESPONSE_OPS = [
  'inventory.refresh',
  'models.list',
  'session.ready',
  'acknowledged',
  'session.injected',
  'session.output',
  'configuration.probe',
] as const;

const CONTENT_REQUEST_OPS = ['content.open', 'content.close', 'content.abort'] as const;
const CONTENT_RESPONSE_OPS = ['content.grant', 'content.finalized'] as const;

const EVENT_KINDS = [
  'message_delta',
  'message_completed',
  'item_upsert',
  'activity',
  'approval_request',
  'question',
  'usage',
  'error',
  'phase_changed',
  'turn',
  'commands_changed',
  'models_changed',
  'inventory_changed',
  'reasoning_delta',
] as const;

export const HARNESS_REQUEST_OPS: readonly string[] = REQUEST_OPS;
export const HARNESS_RESPONSE_OPS: readonly string[] = RESPONSE_OPS;
export const HARNESS_EVENT_KINDS: readonly string[] = EVENT_KINDS;

/** Why a line was not accepted as a frame. Mirrors Rust `FrameError`. */
export type FrameError =
  | { reason: 'malformed'; detail: string }
  | { reason: 'missing_discriminant' }
  | { reason: 'unknown_discriminant'; field: string; value: string }
  | { reason: 'invalid'; frame: string; detail: string }
  | { reason: 'too_large'; bytes: number; limit: number };

export type DecodeResult<T> = { ok: true; frame: T } | { ok: false; error: FrameError };

export function describeFrameError(error: FrameError): string {
  switch (error.reason) {
    case 'malformed':
      return `malformed frame: ${error.detail}`;
    case 'missing_discriminant':
      return "frame has no 't' discriminant";
    case 'unknown_discriminant':
      return `unknown ${error.field}: ${error.value}`;
    case 'invalid':
      return `invalid ${error.frame} frame: ${error.detail}`;
    case 'too_large':
      return `frame is ${error.bytes} bytes, over the ${error.limit} byte limit`;
  }
}

function parseObject(line: string): DecodeResult<Record<string, unknown>> {
  if (line.length > MAX_FRAME_BYTES) {
    return {
      ok: false,
      error: { reason: 'too_large', bytes: line.length, limit: MAX_FRAME_BYTES },
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    return { ok: false, error: { reason: 'malformed', detail: (error as Error).message } };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: { reason: 'malformed', detail: 'frame is not a JSON object' } };
  }
  return { ok: true, frame: value as Record<string, unknown> };
}

function discriminant(object: Record<string, unknown>, field: string): string | null {
  const value = object[field];
  return typeof value === 'string' ? value : null;
}

function requireStrings(object: Record<string, unknown>, fields: readonly string[]): string | null {
  for (const field of fields) {
    if (typeof object[field] !== 'string' || object[field] === '') {
      return `${field} must be a non-empty string`;
    }
  }
  return null;
}

function requireRecord(object: Record<string, unknown>, field: string): string | null {
  const value = object[field];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return `${field} must be an object`;
  }
  return null;
}

/**
 * Decode one line the host sent us.
 *
 * Structural checks are deliberately shallow: enough to guarantee the fields the
 * router dereferences, and no more. Deep validation belongs to the adapter that
 * actually understands the vendor payload.
 */
export function decodeHostFrame(line: string): DecodeResult<HostToHarnessHost> {
  const parsed = parseObject(line);
  if (!parsed.ok) return parsed;
  const object = parsed.frame;

  const frameType = discriminant(object, 't');
  if (frameType === null) return { ok: false, error: { reason: 'missing_discriminant' } };
  if (!(OUTBOUND_FRAMES as readonly string[]).includes(frameType)) {
    return {
      ok: false,
      error: { reason: 'unknown_discriminant', field: 'frame type', value: frameType },
    };
  }

  if (frameType === 'hello' && typeof object.v !== 'number') {
    return {
      ok: false,
      error: { reason: 'invalid', frame: 'hello', detail: 'v must be a number' },
    };
  }

  if (frameType === 'request') {
    const missing = requireStrings(object, ['id']);
    if (missing)
      return { ok: false, error: { reason: 'invalid', frame: 'request', detail: missing } };
    const payload = object.payload;
    if (!payload || typeof payload !== 'object') {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'request', detail: 'payload is missing' },
      };
    }
    const rawPayload = payload as Record<string, unknown>;
    if (rawPayload.op === 'harness_inject_message') {
      rawPayload.op = 'session.inject';
      if (rawPayload.sessionId === undefined && typeof rawPayload.conversationId === 'string') {
        rawPayload.sessionId = rawPayload.conversationId;
      }
    }
    const op = discriminant(rawPayload, 'op');
    if (op === null) {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'request', detail: 'payload.op is missing' },
      };
    }
    if (!(REQUEST_OPS as readonly string[]).includes(op)) {
      return {
        ok: false,
        error: { reason: 'unknown_discriminant', field: 'request op', value: op },
      };
    }
    const detail = validateRequestShape(op, rawPayload);
    if (detail) return { ok: false, error: { reason: 'invalid', frame: 'request', detail } };
  }

  if (frameType === 'content_response') {
    const missing = requireStrings(object, ['id']);
    if (missing) {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'content_response', detail: missing },
      };
    }
    if (typeof object.ok !== 'boolean') {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'content_response', detail: 'ok must be a boolean' },
      };
    }
    if (object.ok) {
      const payload = object.payload as Record<string, unknown> | undefined;
      const op = payload ? discriminant(payload, 'op') : null;
      if (!payload || op === null || !(CONTENT_RESPONSE_OPS as readonly string[]).includes(op)) {
        return {
          ok: false,
          error: { reason: 'invalid', frame: 'content_response', detail: 'payload.op is invalid' },
        };
      }
      const detail = validateContentResponseShape(op, payload);
      if (detail) {
        return { ok: false, error: { reason: 'invalid', frame: 'content_response', detail } };
      }
    } else if (requireRecord(object, 'error')) {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'content_response', detail: 'error is missing' },
      };
    }
  }

  return { ok: true, frame: object as unknown as HostToHarnessHost };
}

/**
 * Fields the session router dereferences before any adapter sees the request.
 *
 * `session.create` and `session.resume` carry `worktreePath` because the Harness
 * Host must never guess a working directory; Rust validated it, and an absent
 * value is a bug, not a default.
 */
function validateRequestShape(op: string, payload: Record<string, unknown>): string | null {
  switch (op) {
    case 'inventory.refresh':
      return null;
    case 'models.list':
      return requireStrings(payload, ['harnessId', 'threadId', 'worktreePath']);
    case 'session.create':
      return validateCustomMcpConfig(payload.customMcpConfig)
        ?? requireStrings(payload, ['sessionId', 'threadId', 'harnessId', 'worktreePath'])
        ?? (payload.sessionMode === undefined || payload.sessionMode === 'tool_free_output'
          || payload.sessionMode === 'canvas_scoped'
          ? null : 'session.create.sessionMode is invalid')
        ?? (payload.filePolicy === undefined || payload.filePolicy === 'read_only'
          || payload.filePolicy === 'mutating'
          ? null : 'session.create.filePolicy is invalid');
    case 'session.resume':
      return validateCustomMcpConfig(payload.customMcpConfig) ?? requireStrings(payload, [
        'sessionId',
        'threadId',
        'harnessId',
        'worktreePath',
        'nativeSessionId',
      ]) ?? (payload.sessionMode === undefined ? null : 'session.resume.sessionMode is invalid')
        ?? (payload.mcpToken === undefined || typeof payload.mcpToken === 'string'
          ? null : 'session.resume.mcpToken is invalid')
        ?? (payload.filePolicy === undefined || payload.filePolicy === 'read_only'
          || payload.filePolicy === 'mutating'
          ? null : 'session.resume.filePolicy is invalid');
    case 'session.send':
      // Empty text is refused: an empty task is never something the user meant.
      return requireStrings(payload, ['sessionId', 'execTurnId', 'text']);
    case 'session.inject': {
      const missing = requireStrings(payload, ['sessionId', 'text']);
      if (missing) return missing;
      if (payload.expectedTurnId !== undefined && (
        typeof payload.expectedTurnId !== 'string' || payload.expectedTurnId.length === 0
      )) {
        return 'session.inject.expectedTurnId is invalid';
      }
      if (payload.interrupt !== undefined && typeof payload.interrupt !== 'boolean') {
        return 'session.inject.interrupt is invalid';
      }
      return null;
    }
    case 'session.invoke_command':
      return requireStrings(payload, ['sessionId', 'execTurnId', 'commandId', 'commandSlash']);
    case 'session.respond': {
      const missing = requireStrings(payload, ['sessionId', 'nativeRequestId']);
      return missing ?? requireRecord(payload, 'response');
    }
    case 'session.interrupt':
    case 'session.close':
    case 'session.output.get':
      return requireStrings(payload, ['sessionId']);
    case 'session.reconcile': {
      const missing = requireStrings(payload, ['sessionId', 'execTurnId', 'reason']);
      if (missing) return missing;
      if (payload.nativeTurnId !== undefined && (
        typeof payload.nativeTurnId !== 'string'
        || payload.nativeTurnId.length === 0 || payload.nativeTurnId.length > 1024
      )) return 'session.reconcile.nativeTurnId is invalid';
      return ['host_restart', 'missing_output', 'pressure'].includes(payload.reason as string)
        ? null
        : 'session.reconcile.reason is invalid';
    }
    case 'configuration.probe':
      return requireStrings(payload, ['harnessId', 'targetId']);
    default:
      return `unhandled op ${op}`;
  }
}

function validateContentResponseShape(op: string, payload: Record<string, unknown>): string | null {
  const required =
    op === 'content.grant'
      ? ['sessionId', 'artifactStreamKey', 'stagingPath', 'capabilityToken']
      : ['sessionId', 'artifactStreamKey'];
  const missing = requireStrings(payload, required);
  if (missing) return missing;
  if (op === 'content.grant') {
    if (!isNonNegativeInteger(payload.maximumBytes) || !isNonNegativeInteger(payload.expiresAt)) {
      return 'maximumBytes and expiresAt must be non-negative integers';
    }
  } else if (!isNonNegativeInteger(payload.byteCount) || typeof payload.complete !== 'boolean') {
    return 'byteCount and complete are invalid';
  }
  return null;
}

/**
 * Decode one line the Harness Host sent. Used by tests and by any tool that
 * replays a captured stream; the Rust decoder is the production consumer.
 */
export function decodeHarnessHostFrame(line: string): DecodeResult<HarnessHostToHost> {
  const parsed = parseObject(line);
  if (!parsed.ok) return parsed;
  const object = parsed.frame;

  const frameType = discriminant(object, 't');
  if (frameType === null) return { ok: false, error: { reason: 'missing_discriminant' } };
  if (!(INBOUND_FRAMES as readonly string[]).includes(frameType)) {
    return {
      ok: false,
      error: { reason: 'unknown_discriminant', field: 'frame type', value: frameType },
    };
  }

  if (frameType === 'event') {
    const envelope = object.envelope as Record<string, unknown> | undefined;
    if (!envelope || typeof envelope !== 'object') {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'event', detail: 'envelope is missing' },
      };
    }
    const missing = requireStrings(envelope, ['eventId']);
    if (missing)
      return { ok: false, error: { reason: 'invalid', frame: 'event', detail: missing } };
    if (typeof envelope.sequence !== 'number' || !Number.isInteger(envelope.sequence)) {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'event', detail: 'sequence must be an integer' },
      };
    }
    const event = envelope.event as Record<string, unknown> | undefined;
    const kind = event ? discriminant(event, 'kind') : null;
    if (kind === null) {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'event', detail: 'envelope.event.kind is missing' },
      };
    }
    if (!(EVENT_KINDS as readonly string[]).includes(kind)) {
      return {
        ok: false,
        error: { reason: 'unknown_discriminant', field: 'event kind', value: kind },
      };
    }
    if (kind === 'item_upsert') {
      const detail = validateItemUpsertShape(event!);
      if (detail) {
        return { ok: false, error: { reason: 'invalid', frame: 'event', detail } };
      }
    }
    if (envelope.runtime !== undefined) {
      const detail = validateRuntimeEventShape(envelope, envelope.runtime);
      if (detail) {
        return { ok: false, error: { reason: 'invalid', frame: 'event', detail } };
      }
    }
  }

  if (frameType === 'response') {
    const missing = requireStrings(object, ['id']);
    if (missing)
      return { ok: false, error: { reason: 'invalid', frame: 'response', detail: missing } };
    if (typeof object.ok !== 'boolean') {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'response', detail: 'ok must be a boolean' },
      };
    }
    const payload = object.payload as Record<string, unknown> | undefined;
    if (payload) {
      const op = discriminant(payload, 'op');
      if (op === null) {
        return {
          ok: false,
          error: { reason: 'invalid', frame: 'response', detail: 'payload.op is missing' },
        };
      }
      if (!(RESPONSE_OPS as readonly string[]).includes(op)) {
        return {
          ok: false,
          error: { reason: 'unknown_discriminant', field: 'response op', value: op },
        };
      }
    }
  }

  if (frameType === 'content_request') {
    const missing = requireStrings(object, ['id']);
    if (missing) {
      return { ok: false, error: { reason: 'invalid', frame: 'content_request', detail: missing } };
    }
    const payload = object.payload as Record<string, unknown> | undefined;
    const op = payload ? discriminant(payload, 'op') : null;
    if (!payload || op === null || !(CONTENT_REQUEST_OPS as readonly string[]).includes(op)) {
      return {
        ok: false,
        error: { reason: 'invalid', frame: 'content_request', detail: 'payload.op is invalid' },
      };
    }
    const detail = validateContentRequestShape(op, payload);
    if (detail) {
      return { ok: false, error: { reason: 'invalid', frame: 'content_request', detail } };
    }
  }

  return { ok: true, frame: object as unknown as HarnessHostToHost };
}

/**
 * Validate the optional runtime projection before it reaches a persistence
 * replay or test consumer. Rust performs the matching schema decode in the
 * production direction; this makes the TypeScript seam equally strict.
 */
function validateRuntimeEventShape(
  envelope: Record<string, unknown>,
  value: unknown,
): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'envelope.runtime must be an object';
  }
  const runtime = value as Record<string, unknown>;
  if (!hasOnlyKeys(runtime, RUNTIME_EVENT_FIELDS)) {
    return 'envelope.runtime contains an unsupported field';
  }
  if (runtime.v !== 1) return 'envelope.runtime.v must be 1';
  const missing = requireStrings(runtime, ['eventId', 'harnessId', 'threadId']);
  if (missing) return `envelope.runtime.${missing}`;
  if (!isNonNegativeInteger(runtime.createdAt)) {
    return 'envelope.runtime.createdAt must be a non-negative integer';
  }
  if (runtime.eventId !== envelope.eventId) {
    return 'envelope.runtime.eventId must match envelope.eventId';
  }
  for (const field of ['turnId', 'itemId', 'requestId']) {
    if (runtime[field] !== undefined && (typeof runtime[field] !== 'string' || runtime[field] === '')) {
      return `envelope.runtime.${field} must be a non-empty string when present`;
    }
  }
  if (runtime.turnId !== undefined && runtime.turnId !== envelope.execTurnId) {
    return 'envelope.runtime.turnId must match envelope.execTurnId';
  }
  const type = discriminant(runtime, 'type');
  if (type === null || !(CANONICAL_RUNTIME_EVENT_TYPES as readonly string[]).includes(type)) {
    return 'envelope.runtime.type is invalid';
  }
  const payload = runtime.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'envelope.runtime.payload must be an object';
  }
  for (const [key, field] of Object.entries(payload as Record<string, unknown>)) {
    if (![
      'code', 'status', 'semanticType', 'requestKind', 'deltaLength', 'complete',
      'taskId', 'spawnTurnId', 'taskLabel', 'taskRole', 'taskStatus',
    ].includes(key)) {
      return `envelope.runtime.payload.${key} is not supported`;
    }
    if (
      ['code', 'status', 'semanticType', 'requestKind', 'taskId', 'spawnTurnId', 'taskLabel', 'taskRole'].includes(key)
      && typeof field !== 'string'
    ) {
      return `envelope.runtime.payload.${key} must be a string`;
    }
    if (key === 'deltaLength' && !isNonNegativeInteger(field)) {
      return 'envelope.runtime.payload.deltaLength must be a non-negative integer';
    }
    if (key === 'complete' && typeof field !== 'boolean') {
      return 'envelope.runtime.payload.complete must be a boolean';
    }
    if (
      key === 'taskStatus'
      && !['working', 'waiting', 'idle', 'completed', 'failed', 'interrupted'].includes(String(field))
    ) {
      return 'envelope.runtime.payload.taskStatus is invalid';
    }
  }
  if (type.startsWith('task.')) {
    const task = payload as Record<string, unknown>;
    if (
      typeof task.taskId !== 'string'
      || typeof task.spawnTurnId !== 'string'
      || typeof task.taskStatus !== 'string'
    ) {
      return 'sub-agent task runtime events require taskId, spawnTurnId, and taskStatus';
    }
    if (type === 'task.started' && (typeof task.taskLabel !== 'string' || task.taskLabel === '')) {
      return 'task.started requires taskLabel';
    }
    if (
      type === 'task.completed'
      && !['completed', 'failed', 'interrupted'].includes(task.taskStatus)
    ) {
      return 'task.completed requires a terminal taskStatus';
    }
  }
  return validateRuntimeRawShape(runtime.raw);
}

function validateRuntimeRawShape(value: unknown): string | null {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'envelope.runtime.raw must be an object';
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_RUNTIME_RAW_BYTES) {
    return 'envelope.runtime.raw exceeds its byte budget';
  }
  const raw = value as Record<string, unknown>;
  if (!hasOnlyKeys(raw, RUNTIME_RAW_FIELDS)) {
    return 'envelope.runtime.raw contains an unsupported field';
  }
  if (typeof raw.source !== 'string' || !(CANONICAL_RUNTIME_RAW_SOURCES as readonly string[]).includes(raw.source)) {
    return 'envelope.runtime.raw.source is invalid';
  }
  if (raw.method !== undefined && (typeof raw.method !== 'string' || !/^[A-Za-z0-9._:/-]{1,160}$/.test(raw.method))) {
    return 'envelope.runtime.raw.method is invalid';
  }
  if (raw.truncated !== undefined && typeof raw.truncated !== 'boolean') {
    return 'envelope.runtime.raw.truncated must be a boolean';
  }
  if (raw.metadata === undefined) return null;
  if (!raw.metadata || typeof raw.metadata !== 'object' || Array.isArray(raw.metadata)) {
    return 'envelope.runtime.raw.metadata must be an object';
  }
  const metadata = Object.entries(raw.metadata as Record<string, unknown>);
  if (metadata.length > RUNTIME_RAW_METADATA_LIMIT) {
    return 'envelope.runtime.raw.metadata exceeds its field budget';
  }
  for (const [key, field] of metadata) {
    if (!isSafeRuntimeMetadataKey(key)) {
      return 'envelope.runtime.raw.metadata contains an unsafe field';
    }
    if (field !== null && typeof field !== 'boolean' && (typeof field !== 'number' || !Number.isFinite(field)) && typeof field !== 'string') {
      return 'envelope.runtime.raw.metadata values must be scalar';
    }
    if (typeof field === 'string' && Buffer.byteLength(field, 'utf8') > RUNTIME_RAW_VALUE_BYTES) {
      return 'envelope.runtime.raw.metadata string exceeds its byte budget';
    }
  }
  return null;
}

const RUNTIME_EVENT_FIELDS = [
  'v', 'eventId', 'harnessId', 'threadId', 'turnId', 'itemId', 'requestId', 'createdAt', 'type', 'payload', 'raw',
] as const;
const RUNTIME_RAW_FIELDS = ['source', 'method', 'metadata', 'truncated'] as const;
const UNSAFE_RUNTIME_METADATA_KEY = /(?:api[_-]?key|authorization|command|content|cookie|credential|directory|env|file|location|message|output|password|path|prompt|secret|text|token|url|argv)/iu;

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isSafeRuntimeMetadataKey(key: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) && !UNSAFE_RUNTIME_METADATA_KEY.test(key);
}

function validateItemUpsertShape(event: Record<string, unknown>): string | null {
  const missing = requireStrings(event, ['canonicalKey', 'semanticType', 'normalizedStatus']);
  if (missing) return missing;
  if (!isNonNegativeInteger(event.revision)) return 'item revision must be a non-negative integer';
  if (!Array.isArray(event.blocks) || event.blocks.length > 64) {
    return 'item blocks must be a bounded array';
  }
  for (const value of event.blocks) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'item block is invalid';
    const block = value as Record<string, unknown>;
    const blockMissing = requireStrings(block, ['blockKey', 'semanticType']);
    if (blockMissing) return blockMissing;
    if (
      block.contentModelVersion !== 1
      || !isNonNegativeInteger(block.ordinal)
      || !isNonNegativeInteger(block.revision)
      || typeof block.complete !== 'boolean'
    ) return 'item block version, ordinal, revision, or completeness is invalid';
    const storage = block.storage;
    if (!storage || typeof storage !== 'object' || Array.isArray(storage)) {
      return 'item block storage is invalid';
    }
    const storageKind = discriminant(storage as Record<string, unknown>, 'kind');
    if (!['inline_text', 'inline_json', 'reference'].includes(storageKind ?? '')) {
      return 'item block storage kind is invalid';
    }
  }
  return null;
}

function validateContentRequestShape(op: string, payload: Record<string, unknown>): string | null {
  const common = requireStrings(payload, ['sessionId', 'execTurnId', 'artifactStreamKey']);
  if (common) return common;
  if (!isNonNegativeInteger(payload.bindingGeneration)) {
    return 'bindingGeneration must be a non-negative integer';
  }
  if (op === 'content.open') {
    const missing = requireStrings(payload, [
      'ownerCanonicalKey',
      'blockKey',
      'semanticType',
      'mediaType',
    ]);
    if (missing) return missing;
    if (
      !isNonNegativeInteger(payload.ordinal) ||
      !isNonNegativeInteger(payload.revision) ||
      !isNonNegativeInteger(payload.contentModelVersion) ||
      payload.contentModelVersion === 0
    ) {
      return 'content block version, ordinal, and revision are invalid';
    }
    if (!isNonNegativeInteger(payload.maximumBytes) || payload.maximumBytes === 0) {
      return 'maximumBytes must be a positive integer';
    }
    return null;
  }
  const missing = requireStrings(payload, ['capabilityToken']);
  if (missing) return missing;
  if (op === 'content.close') {
    const closeMissing = requireStrings(payload, ['sha256']);
    if (closeMissing) return closeMissing;
    if (!isNonNegativeInteger(payload.byteCount)) return 'byteCount must be a non-negative integer';
  }
  return null;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Encode one frame as a single NDJSON line, newline excluded. */
export function encodeFrame(frame: HostToHarnessHost | HarnessHostToHost): string {
  const line = JSON.stringify(frame);
  if (line.includes('\n')) {
    throw new Error('a harness protocol frame must serialise to a single line');
  }
  return line;
}

/** Convenience constructors so discriminant literals live in one place. */
export const harnessHost = {
  ready(version: number, hostVersion: string, packs: string[]): HarnessHostToHost {
    return { t: 'ready', v: version, hostVersion, packs };
  },
  fatal(message: string): HarnessHostToHost {
    return { t: 'fatal', message };
  },
  ok(id: string, payload: HarnessResponse): HarnessHostToHost {
    return { t: 'response', id, ok: true, payload };
  },
  failed(id: string, error: HarnessFailure): HarnessHostToHost {
    return { t: 'response', id, ok: false, error };
  },
  event(
    eventId: string,
    sessionId: string | null,
    sequence: number,
    at: number,
    event: HarnessEvent,
    execTurnId?: string,
    bindingGeneration?: number,
    runtime?: HarnessRuntimeEvent,
  ): HarnessHostToHost {
    return {
      t: 'event',
      envelope: {
        eventId,
        sessionId,
        sequence,
        at,
        event,
        ...(runtime === undefined ? {} : { runtime }),
        ...(execTurnId ? { execTurnId } : {}),
        ...(bindingGeneration === undefined ? {} : { bindingGeneration }),
      },
    };
  },
} as const;

export const host = {
  hello(version: number): HostToHarnessHost {
    return { t: 'hello', v: version };
  },
  shutdown(): HostToHarnessHost {
    return { t: 'shutdown' };
  },
  request(id: string, payload: HarnessRequest): HostToHarnessHost {
    return { t: 'request', id, payload };
  },
} as const;

/** Report only a fixed shape failure; private configuration can contain secrets. */
function validateCustomMcpConfig(value: unknown): string | null {
  try { parseCustomMcpConfig(value); return null; } catch { return 'customMcpConfig is invalid'; }
}
