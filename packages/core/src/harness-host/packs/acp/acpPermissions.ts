/**
 * ACP interactive permission and user-question mediation.
 */

import type * as acp from '@agentclientprotocol/sdk';

import { AdapterError } from '../../adapter.js';
import {
  emitAcpDurableEvent,
  emitAcpSessionEvent,
  nextAcpEventId,
  type AcpEventRuntimeContext,
  type AcpPackSession,
} from './acpSessionEvents.js';

export type PendingAcpInteraction =
  | {
    readonly kind: 'approval';
    readonly optionIds: Set<string>;
    readonly resolve: (response: acp.RequestPermissionResponse) => void;
  }
  | {
    readonly kind: 'question';
    readonly resolveReply: (response: Record<string, unknown>) => acp.RequestPermissionResponse;
    readonly resolve: (response: acp.RequestPermissionResponse) => void;
  };

export async function handleAcpPermissionRequest(
  ctx: AcpEventRuntimeContext,
  session: AcpPackSession,
  request: acp.RequestPermissionRequest,
): Promise<acp.RequestPermissionResponse> {
  if (session.closed || request.sessionId !== session.nativeSessionId) {
    return { outcome: { outcome: 'cancelled' } };
  }
  const questionKind = request.toolCall.kind == null || ['read', 'search', 'think', 'other'].includes(request.toolCall.kind);
  const question = questionKind ? ctx.dialect.questionFromPermission?.(request) : undefined;
  if (session.toolFree || (session.readOnly && !question && request.toolCall.kind !== 'read' && request.toolCall.kind !== 'search')) {
    const rejectOption = request.options.find(
      (option) => option.kind === 'reject_once' || option.kind === 'reject_always',
    );
    return rejectOption
      ? { outcome: { outcome: 'selected', optionId: rejectOption.optionId } }
      : { outcome: { outcome: 'cancelled' } };
  }
  const nativeRequestId = request.toolCall.toolCallId;
  if (session.pendingPermissions.has(nativeRequestId)) {
    return { outcome: { outcome: 'cancelled' } };
  }

  session.turnOutputObserved = true;
  if (question) {
    const response = new Promise<acp.RequestPermissionResponse>((resolve) => {
      session.pendingPermissions.set(nativeRequestId, {
        kind: 'question',
        resolveReply: question.resolveReply,
        resolve,
      });
    });
    const choices = question.choices?.map((choice) => choice.label);
    try {
      await emitAcpDurableEvent(ctx, session, `question:${nativeRequestId}`, {
        kind: 'question',
        nativeRequestId,
        prompt: limitText(question.prompt, 400),
        ...(choices && choices.length > 0 ? { choices } : {}),
      });
    } catch (error) {
      const pending = session.pendingPermissions.get(nativeRequestId);
      session.pendingPermissions.delete(nativeRequestId);
      pending?.resolve({ outcome: { outcome: 'cancelled' } });
      throw error;
    }
    emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'phase-waiting'), {
      kind: 'phase_changed',
      phase: 'waiting',
    });
    return response;
  }

  if (session.transcriptProtocol === 'v2') {
    const normalizedCall = ctx.dialect.normalizeToolUpdate
      ? ctx.dialect.normalizeToolUpdate(request.toolCall)
      : request.toolCall;
    await ctx.transcriptMapper.upsertPermissionTool(session, session.transcriptState, normalizedCall);
  }
  const options = request.options.map((option) => ({
    id: option.optionId,
    label: option.name,
    allows: option.kind === 'allow_once' || option.kind === 'allow_always',
  }));
  const response = new Promise<acp.RequestPermissionResponse>((resolve) => {
    session.pendingPermissions.set(nativeRequestId, {
      kind: 'approval',
      optionIds: new Set(request.options.map((option) => option.optionId)),
      resolve,
    });
  });
  const defaultTitle = request.toolCall.title ?? `${ctx.displayName} needs approval`;
  const customSummary = ctx.dialect.permissionSummary?.(request);
  try {
    await emitAcpDurableEvent(ctx, session, `approval:${nativeRequestId}`, {
      kind: 'approval_request',
      nativeRequestId,
      title: limitText(defaultTitle, 160),
      summary: limitText(customSummary ?? defaultTitle, 400),
      options,
    });
  } catch (error) {
    const pending = session.pendingPermissions.get(nativeRequestId);
    session.pendingPermissions.delete(nativeRequestId);
    pending?.resolve({ outcome: { outcome: 'cancelled' } });
    throw error;
  }
  emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'phase-waiting'), {
    kind: 'phase_changed',
    phase: 'waiting',
  });
  return response;
}

export function respondToAcpInteraction(
  session: AcpPackSession,
  displayName: string,
  nativeRequestId: string,
  response: Record<string, unknown>,
): void {
  const pending = session.pendingPermissions.get(nativeRequestId);
  if (!pending) {
    throw new AdapterError('invalid_request', `That ${displayName} request is no longer pending.`);
  }
  session.pendingPermissions.delete(nativeRequestId);
  if (pending.kind === 'question') {
    pending.resolve(pending.resolveReply(response));
    return;
  }
  const selected = typeof response.decision === 'string' ? response.decision : null;
  pending.resolve(
    selected && pending.optionIds.has(selected) && response.allow === true
      ? { outcome: { outcome: 'selected', optionId: selected } }
      : { outcome: { outcome: 'cancelled' } },
  );
}

function limitText(text: string, maximum: number): string {
  return text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`;
}
