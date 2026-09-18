import type {
  ApprovalRequestEvent,
  QuestionEvent,
} from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';

export type PendingHarnessDecision =
  | { kind: 'approval'; itemId: string; request: ApprovalRequestEvent }
  | { kind: 'question'; itemId: string; request: QuestionEvent };

/**
 * An answered decision, reconstructed entirely from durable ledger items so it
 * survives reload and rebind. The prompt comes from the original request item's
 * `payloadJson`; the answer comes from the matching `approval_response` item.
 * No transient state and no schema change are involved.
 */
export interface SettledHarnessDecision {
  kind: 'approval' | 'question';
  itemId: string;
  /** The approval title or the question prompt - the heading of the receipt. */
  prompt: string;
  /** The described command or change, for approvals. */
  summary?: string;
  /** The resolved, human-readable answer. Empty while a fresh answer is still
   * being persisted, in which case the receipt shows only that it was answered. */
  answer: string;
}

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

interface DecisionResponse {
  payload: Record<string, unknown> | null;
  answerText: string | null;
}

function responsesByNativeRequestId(items: HarnessLedgerItem[]): Map<string, DecisionResponse> {
  const map = new Map<string, DecisionResponse>();
  for (const item of items) {
    if (item.kind !== 'approval_response') continue;
    const id = nativeRequestIdFromResponse(item);
    if (id === null) continue;
    map.set(id, { payload: objectPayload(item), answerText: item.textContent });
  }
  return map;
}

function innerResponse(response: DecisionResponse): Record<string, unknown> | null {
  const inner = response.payload?.response;
  return inner && typeof inner === 'object' && !Array.isArray(inner)
    ? inner as Record<string, unknown>
    : null;
}

function approvalAnswer(request: ApprovalRequestEvent, response: DecisionResponse): string {
  const inner = innerResponse(response);
  const decisionId = typeof inner?.decision === 'string' ? inner.decision : null;
  const option = decisionId ? request.options.find((candidate) => candidate.id === decisionId) : undefined;
  if (option) return option.label;
  return inner?.allow === true ? 'Allowed' : 'Declined';
}

function questionAnswer(response: DecisionResponse): string {
  if (response.answerText && response.answerText.trim() !== '') return response.answerText;
  const inner = innerResponse(response);
  return typeof inner?.answer === 'string' ? inner.answer : '';
}

/**
 * Rebuilds the answered decisions as durable receipts. An answered approval or
 * question must never vanish from history, so every request item that has a
 * matching response item becomes a settled receipt.
 */
export function settledHarnessDecisions(items: HarnessLedgerItem[]): SettledHarnessDecision[] {
  const responses = responsesByNativeRequestId(items);
  return items.flatMap((item): SettledHarnessDecision[] => {
    if (item.kind === 'approval_request') {
      const request = approvalRequest(item);
      if (!request) return [];
      const response = responses.get(request.nativeRequestId);
      return response
        ? [{ kind: 'approval', itemId: item.id, prompt: request.title, summary: request.summary, answer: approvalAnswer(request, response) }]
        : [];
    }
    if (item.kind === 'question') {
      const request = questionRequest(item);
      if (!request) return [];
      const response = responses.get(request.nativeRequestId);
      return response
        ? [{ kind: 'question', itemId: item.id, prompt: request.prompt, answer: questionAnswer(response) }]
        : [];
    }
    return [];
  });
}

/**
 * A receipt for a decision answered this session whose durable response item has
 * not synced yet. It reads as answered - never as a vanished card - and is
 * replaced by the fully-resolved receipt the moment the response lands.
 */
export function optimisticSettledDecision(decision: PendingHarnessDecision): SettledHarnessDecision {
  if (decision.kind === 'approval') {
    return { kind: 'approval', itemId: decision.itemId, prompt: decision.request.title, summary: decision.request.summary, answer: '' };
  }
  return { kind: 'question', itemId: decision.itemId, prompt: decision.request.prompt, answer: '' };
}

/** Rebuilds the unanswered durable decision queue, ignoring unknown history. */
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
