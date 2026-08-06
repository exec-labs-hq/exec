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

export { HARNESS_PROTOCOL_VERSION } from './protocol.generated.js';

/** Largest single frame. Must match `MAX_FRAME_BYTES` in the Rust decoder. */
export const MAX_FRAME_BYTES = 512 * 1024;

/** Frame discriminants for each direction. */
const OUTBOUND_FRAMES = ['hello', 'shutdown', 'request'] as const;
const INBOUND_FRAMES = ['ready', 'fatal', 'response', 'event'] as const;

/** Nested union discriminants, checked because they have the same weakness. */
const REQUEST_OPS = [
  'inventory.refresh',
  'session.create',
  'session.resume',
  'session.send',
  'session.invoke_command',
  'session.respond',
  'session.interrupt',
  'session.close',
  'configuration.probe',
] as const;

const RESPONSE_OPS = [
  'inventory.refresh',
  'session.ready',
  'acknowledged',
  'configuration.probe',
] as const;

const EVENT_KINDS = [
  'message_delta',
  'message_completed',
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
    return { ok: false, error: { reason: 'too_large', bytes: line.length, limit: MAX_FRAME_BYTES } };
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

function requireStrings(
  object: Record<string, unknown>,
  fields: readonly string[],
): string | null {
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
    return { ok: false, error: { reason: 'unknown_discriminant', field: 'frame type', value: frameType } };
  }

  if (frameType === 'hello' && typeof object.v !== 'number') {
    return { ok: false, error: { reason: 'invalid', frame: 'hello', detail: 'v must be a number' } };
  }

  if (frameType === 'request') {
    const missing = requireStrings(object, ['id']);
    if (missing) return { ok: false, error: { reason: 'invalid', frame: 'request', detail: missing } };
    const payload = object.payload;
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: { reason: 'invalid', frame: 'request', detail: 'payload is missing' } };
    }
    const op = discriminant(payload as Record<string, unknown>, 'op');
    if (op === null) {
      return { ok: false, error: { reason: 'invalid', frame: 'request', detail: 'payload.op is missing' } };
    }
    if (!(REQUEST_OPS as readonly string[]).includes(op)) {
      return { ok: false, error: { reason: 'unknown_discriminant', field: 'request op', value: op } };
    }
    const detail = validateRequestShape(op, payload as Record<string, unknown>);
    if (detail) return { ok: false, error: { reason: 'invalid', frame: 'request', detail } };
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
    case 'session.create':
      return requireStrings(payload, ['sessionId', 'threadId', 'harnessId', 'worktreePath']);
    case 'session.resume':
      return requireStrings(payload, [
        'sessionId',
        'threadId',
        'harnessId',
        'worktreePath',
        'nativeSessionId',
      ]);
    case 'session.send':
      // Empty text is refused: an empty task is never something the user meant.
      return requireStrings(payload, ['sessionId', 'text']);
    case 'session.invoke_command':
      return requireStrings(payload, ['sessionId', 'commandId', 'commandSlash']);
    case 'session.respond': {
      const missing = requireStrings(payload, ['sessionId', 'nativeRequestId']);
      return missing ?? requireRecord(payload, 'response');
    }
    case 'session.interrupt':
    case 'session.close':
      return requireStrings(payload, ['sessionId']);
    case 'configuration.probe':
      return requireStrings(payload, ['harnessId', 'targetId']);
    default:
      return `unhandled op ${op}`;
  }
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
    return { ok: false, error: { reason: 'unknown_discriminant', field: 'frame type', value: frameType } };
  }

  if (frameType === 'event') {
    const envelope = object.envelope as Record<string, unknown> | undefined;
    if (!envelope || typeof envelope !== 'object') {
      return { ok: false, error: { reason: 'invalid', frame: 'event', detail: 'envelope is missing' } };
    }
    const missing = requireStrings(envelope, ['eventId']);
    if (missing) return { ok: false, error: { reason: 'invalid', frame: 'event', detail: missing } };
    if (typeof envelope.sequence !== 'number' || !Number.isInteger(envelope.sequence)) {
      return { ok: false, error: { reason: 'invalid', frame: 'event', detail: 'sequence must be an integer' } };
    }
    const event = envelope.event as Record<string, unknown> | undefined;
    const kind = event ? discriminant(event, 'kind') : null;
    if (kind === null) {
      return { ok: false, error: { reason: 'invalid', frame: 'event', detail: 'envelope.event.kind is missing' } };
    }
    if (!(EVENT_KINDS as readonly string[]).includes(kind)) {
      return { ok: false, error: { reason: 'unknown_discriminant', field: 'event kind', value: kind } };
    }
  }

  if (frameType === 'response') {
    const missing = requireStrings(object, ['id']);
    if (missing) return { ok: false, error: { reason: 'invalid', frame: 'response', detail: missing } };
    if (typeof object.ok !== 'boolean') {
      return { ok: false, error: { reason: 'invalid', frame: 'response', detail: 'ok must be a boolean' } };
    }
    const payload = object.payload as Record<string, unknown> | undefined;
    if (payload) {
      const op = discriminant(payload, 'op');
      if (op === null) {
        return { ok: false, error: { reason: 'invalid', frame: 'response', detail: 'payload.op is missing' } };
      }
      if (!(RESPONSE_OPS as readonly string[]).includes(op)) {
        return { ok: false, error: { reason: 'unknown_discriminant', field: 'response op', value: op } };
      }
    }
  }

  return { ok: true, frame: object as unknown as HarnessHostToHost };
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
  ): HarnessHostToHost {
    return { t: 'event', envelope: { eventId, sessionId, sequence, at, event } };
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
