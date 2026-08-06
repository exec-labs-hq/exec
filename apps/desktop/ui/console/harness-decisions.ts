import type {
  ApprovalRequestEvent,
  QuestionEvent,
} from '../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessLedgerItem } from '../shared/ipc.js';

export type PendingHarnessDecision =
  | { kind: 'approval'; itemId: string; request: ApprovalRequestEvent }
  | { kind: 'question'; itemId: string; request: QuestionEvent };

function objectPayload(item: HarnessLedgerItem): Record<string, unknown> | null {
  if (!item.payloadJson) return null;
  try {
    const value: unknown = JSON.parse(item.payloadJson);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function nativeRequestIdFromResponse(item: HarnessLedgerItem): string | null {
  const payload = objectPayload(item);
  return typeof payload?.nativeRequestId === 'string' ? payload.nativeRequestId : null;
}

function approvalRequest(item: HarnessLedgerItem): ApprovalRequestEvent | null {
  const payload = objectPayload(item);
  if (payload?.kind !== 'approval_request' || typeof payload.nativeRequestId !== 'string') return null;
  if (typeof payload.title !== 'string' || typeof payload.summary !== 'string' || !Array.isArray(payload.options)) return null;
  return payload as unknown as ApprovalRequestEvent;
}

function questionRequest(item: HarnessLedgerItem): QuestionEvent | null {
  const payload = objectPayload(item);
  if (payload?.kind !== 'question' || typeof payload.nativeRequestId !== 'string' || typeof payload.prompt !== 'string') return null;
  if (payload.choices !== undefined && !Array.isArray(payload.choices)) return null;
  return payload as unknown as QuestionEvent;
}

/**
 * Rebuild the pending decision queue from durable ledger items.
 *
 * A decision stays visible across a restart until its matching response is
 * durable. Unknown historical payloads are ignored instead of guessed at.
 */
export function pendingHarnessDecisions(items: HarnessLedgerItem[]): PendingHarnessDecision[] {
  const answered = new Set(
    items
      .filter((item) => item.kind === 'approval_response')
      .map(nativeRequestIdFromResponse)
      .filter((id): id is string => id !== null),
  );

  return items.flatMap((item): PendingHarnessDecision[] => {
    if (item.kind === 'approval_request') {
      const request = approvalRequest(item);
      return request && !answered.has(request.nativeRequestId)
        ? [{ kind: 'approval', itemId: item.id, request }]
        : [];
    }
    if (item.kind === 'question') {
      const request = questionRequest(item);
      return request && !answered.has(request.nativeRequestId)
        ? [{ kind: 'question', itemId: item.id, request }]
        : [];
    }
    return [];
  });
}
