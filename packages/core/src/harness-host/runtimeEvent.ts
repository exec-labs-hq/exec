/**
 * Versioned, durable runtime projection for one Harness Host event.
 *
 * Adapters may suggest only the event type, correlations, and bounded raw
 * metadata. The Host adds the binding identity and observation timestamp so a
 * vendor cannot claim another harness or thread on the persisted seam.
 */

import type { HarnessEvent } from './protocol.js';
import { REASONING_SEMANTIC_TYPE } from './reasoning.js';

export const RUNTIME_RAW_METADATA_LIMIT = 24;
export const RUNTIME_RAW_VALUE_BYTES = 256;
export const MAX_RUNTIME_RAW_BYTES = 8 * 1024;

export const CANONICAL_RUNTIME_EVENT_TYPES = [
  'turn.started',
  'turn.completed',
  'turn.aborted',
  'item.started',
  'item.updated',
  'item.completed',
  'content.delta',
  'task.started',
  'task.progress',
  'task.updated',
  'task.completed',
  'request.opened',
  'request.resolved',
  'user-input.requested',
  'user-input.resolved',
  'runtime.warning',
  'runtime.error',
] as const;

export type HarnessRuntimeEventType = (typeof CANONICAL_RUNTIME_EVENT_TYPES)[number];

export type HarnessRuntimeRawSource =
  | 'adapter_event'
  | 'vendor_notification'
  | 'vendor_request'
  | 'vendor_response'
  | 'runtime';

export const CANONICAL_RUNTIME_RAW_SOURCES: readonly HarnessRuntimeRawSource[] = [
  'adapter_event', 'vendor_notification', 'vendor_request', 'vendor_response', 'runtime',
];

/** Scalar-only diagnostic metadata. Raw content, tool arguments, and paths never cross this seam. */
export interface HarnessRuntimeRawMetadata {
  readonly [key: string]: boolean | number | string | null;
}

/** Safe-to-persist vendor provenance. This is operational metadata, never transcript UI data. */
export interface HarnessRuntimeRaw {
  readonly source: HarnessRuntimeRawSource;
  readonly method?: string;
  readonly metadata?: HarnessRuntimeRawMetadata;
  /** Set when an unsafe, oversized, or unsupported source field was omitted. */
  readonly truncated?: boolean;
}

/** Untrusted adapter input. It is redacted and bounded before becoming `HarnessRuntimeRaw`. */
export interface HarnessRuntimeRawInput {
  readonly source: HarnessRuntimeRawSource;
  readonly method?: string;
  readonly metadata?: Record<string, unknown>;
}

/** Typed, content-free facts used by all canonical event variants. */
export interface HarnessRuntimeEventPayload {
  readonly code?: string;
  readonly status?: string;
  readonly semanticType?: string;
  readonly deltaLength?: number;
  readonly complete?: boolean;
  readonly requestKind?: string;
  /** Stable child-thread identity for a `task.*` projection. */
  readonly taskId?: string;
  /** Durable parent turn that created this child task. Never the child turn id. */
  readonly spawnTurnId?: string;
  /** Bounded display name for a child task, safe for the task card. */
  readonly taskLabel?: string;
  /** Bounded role selected by the child runtime, when it provided one. */
  readonly taskRole?: string;
  /** The task state, deliberately distinct from legacy event status. */
  readonly taskStatus?: 'working' | 'waiting' | 'idle' | 'completed' | 'failed' | 'interrupted';
}

/**
 * The adapter-authored part of a runtime event.
 *
 * `harnessId`, `threadId`, `eventId`, and `createdAt` are intentionally absent:
 * those values belong to the Host's bound session, not to vendor input.
 */
export interface HarnessRuntimeEventDraft {
  readonly type: HarnessRuntimeEventType;
  readonly turnId?: string;
  readonly itemId?: string;
  readonly requestId?: string;
  readonly payload: HarnessRuntimeEventPayload;
  readonly raw?: HarnessRuntimeRawInput;
}

/** Schema-checked canonical runtime record persisted beneath the live envelope. */
export interface HarnessRuntimeEvent {
  readonly v: 1;
  readonly eventId: string;
  readonly harnessId: string;
  readonly threadId: string;
  readonly turnId?: string;
  readonly itemId?: string;
  readonly requestId?: string;
  readonly createdAt: number;
  readonly type: HarnessRuntimeEventType;
  readonly payload: HarnessRuntimeEventPayload;
  /** Operational provenance only. Renderers must use the legacy event payload, never this field. */
  readonly raw?: HarnessRuntimeRaw;
}

export interface CreateHarnessRuntimeEventInput {
  readonly eventId: string;
  readonly harnessId: string;
  readonly threadId: string;
  readonly createdAt: number;
  readonly draft: HarnessRuntimeEventDraft;
}

/** Builds the host-owned event after normalizing untrusted raw metadata. */
export function createHarnessRuntimeEvent(
  input: CreateHarnessRuntimeEventInput,
): HarnessRuntimeEvent {
  const raw = redactRuntimeRaw(input.draft.raw);
  return {
    v: 1,
    eventId: input.eventId,
    harnessId: input.harnessId,
    threadId: input.threadId,
    ...(input.draft.turnId === undefined ? {} : { turnId: input.draft.turnId }),
    ...(input.draft.itemId === undefined ? {} : { itemId: input.draft.itemId }),
    ...(input.draft.requestId === undefined ? {} : { requestId: input.draft.requestId }),
    createdAt: input.createdAt,
    type: input.draft.type,
    payload: input.draft.payload,
    ...(raw === undefined ? {} : { raw }),
  };
}

/**
 * Compatibility projection for existing adapters. It deliberately carries no
 * transcript text or tool payload, because `envelope.event` remains the sole
 * renderer input until each adapter is migrated to native canonical emission.
 */
export function runtimeEventDraftFromLegacy(event: HarnessEvent): HarnessRuntimeEventDraft {
  switch (event.kind) {
    case 'turn':
      return {
        type: event.status === 'started'
          ? 'turn.started'
          : event.status === 'completed'
            ? 'turn.completed'
            : 'turn.aborted',
        payload: { status: event.status },
      };
    case 'message_delta':
      return { type: 'content.delta', itemId: event.itemId, payload: { deltaLength: event.text.length } };
    case 'reasoning_delta':
      return {
        type: 'content.delta',
        itemId: event.itemId,
        payload: { deltaLength: event.text.length, semanticType: REASONING_SEMANTIC_TYPE },
      };
    case 'message_completed':
      return {
        type: 'content.delta',
        itemId: event.itemId,
        payload: { deltaLength: event.text.length, complete: true },
      };
    case 'item_upsert':
      return itemUpsertRuntimeDraft(event);
    case 'activity':
      return activityRuntimeDraft(event);
    case 'approval_request':
      return {
        type: 'request.opened',
        requestId: event.nativeRequestId,
        payload: { requestKind: 'approval' },
      };
    case 'question':
      return {
        type: 'user-input.requested',
        requestId: event.nativeRequestId,
        payload: { requestKind: 'question' },
      };
    case 'error':
      return { type: 'runtime.error', payload: { code: event.failure.code } };
    case 'usage':
      return { type: 'runtime.warning', payload: { code: 'legacy.usage' } };
    case 'phase_changed':
      return { type: 'runtime.warning', payload: { code: `legacy.phase.${event.phase}` } };
    case 'commands_changed':
      return { type: 'runtime.warning', payload: { code: 'legacy.commands_changed' } };
    case 'models_changed':
      return { type: 'runtime.warning', payload: { code: 'legacy.models_changed' } };
    case 'inventory_changed':
      return { type: 'runtime.warning', payload: { code: 'legacy.inventory_changed' } };
  }
}

function itemUpsertRuntimeDraft(
  event: Extract<HarnessEvent, { kind: 'item_upsert' }>,
): HarnessRuntimeEventDraft {
  const itemId = event.nativeItemId ?? event.canonicalKey;
  if (event.normalizedStatus === 'succeeded') {
    return { type: 'item.completed', itemId, payload: { status: 'succeeded', semanticType: event.semanticType } };
  }
  if (event.normalizedStatus === 'working') {
    return {
      type: event.revision === 0 ? 'item.started' : 'item.updated',
      itemId,
      payload: { status: 'working', semanticType: event.semanticType },
    };
  }
  return {
    type: event.normalizedStatus === 'failed' ? 'runtime.error' : 'runtime.warning',
    itemId,
    payload: { code: `legacy.item.${event.normalizedStatus}`, semanticType: event.semanticType },
  };
}

function activityRuntimeDraft(
  event: Extract<HarnessEvent, { kind: 'activity' }>,
): HarnessRuntimeEventDraft {
  if (event.status === 'started') return { type: 'item.started', itemId: event.itemId, payload: { status: event.status } };
  if (event.status === 'succeeded') return { type: 'item.completed', itemId: event.itemId, payload: { status: event.status } };
  return {
    type: event.status === 'failed' ? 'runtime.error' : 'runtime.warning',
    itemId: event.itemId,
    payload: { code: `legacy.activity.${event.status}` },
  };
}

/** Removes content and secrets, enforces scalar metadata, and applies an 8 KiB byte budget. */
export function redactRuntimeRaw(input: HarnessRuntimeRawInput | undefined): HarnessRuntimeRaw | undefined {
  if (!input || !isRawSource(input.source)) return undefined;
  let truncated = false;
  let method: string | undefined;
  if (input.method !== undefined) {
    if (!/^[A-Za-z0-9._:/-]{1,160}$/.test(input.method)) truncated = true;
    else method = input.method;
  }
  const metadata: Record<string, boolean | number | string | null> = {};
  for (const [key, value] of Object.entries(input.metadata ?? {}).sort(([left], [right]) => left.localeCompare(right))) {
    if (Object.keys(metadata).length === RUNTIME_RAW_METADATA_LIMIT) {
      truncated = true;
      break;
    }
    const sanitized = sanitizeMetadataValue(key, value);
    if (sanitized === undefined) {
      truncated = true;
      continue;
    }
    metadata[key] = sanitized;
  }
  const raw: HarnessRuntimeRaw = {
    source: input.source,
    ...(method === undefined ? {} : { method }),
    ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
    ...(truncated ? { truncated: true } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') <= MAX_RUNTIME_RAW_BYTES) return raw;
  return { source: input.source, ...(method === undefined ? {} : { method }), truncated: true };
}

function isRawSource(value: string): value is HarnessRuntimeRawSource {
  return (CANONICAL_RUNTIME_RAW_SOURCES as readonly string[]).includes(value);
}

const UNSAFE_METADATA_KEY = /(?:api[_-]?key|authorization|command|content|cookie|credential|directory|env|file|location|message|output|password|path|prompt|secret|text|token|url|argv)/iu;

function sanitizeMetadataValue(key: string, value: unknown): boolean | number | string | null | undefined {
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) || UNSAFE_METADATA_KEY.test(key)) return undefined;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const redacted = value
    .replace(/(authorization|bearer|token|api[_-]?key|secret|password)\s*[:=]\s*[^\s,;]+/giu, '$1=[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,})\b/gu, '[REDACTED]');
  return truncateUtf8(redacted, RUNTIME_RAW_VALUE_BYTES);
}

function truncateUtf8(value: string, maximumBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maximumBytes) return value;
  const suffix = '[truncated]';
  let end = value.length;
  while (end > 0 && Buffer.byteLength(value.slice(0, end) + suffix, 'utf8') > maximumBytes) end -= 1;
  return value.slice(0, end) + suffix;
}
