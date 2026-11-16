/**
 * ACP turn prompt dispatch, settlement, and unexpected process exit handling.
 */

import { AdapterError, type TurnDispatchContext } from '../../adapter.js';
import { browserPromptPreamble } from '../../mcp/execMcpServer.js';
import { applyAcpTurnEffort } from './acpConfigCatalog.js';
import {
  emitAcpDurableEvent,
  emitAcpSessionEvent,
  nextAcpEventId,
  type AcpEventRuntimeContext,
  type AcpPackSession,
} from './acpSessionEvents.js';
import { toAcpAdapterError } from './acpSessionSetup.js';
import { closeCanvasOwner, ignoreCanvasCloseFailure, isCanvasSession } from './canvasClosure.js';

export async function dispatchAcpPromptTurn(
  ctx: AcpEventRuntimeContext,
  session: AcpPackSession,
  exactText: string,
  context?: TurnDispatchContext,
): Promise<void> {
  if (session.prompting) {
    throw new AdapterError('invalid_request', `${ctx.displayName} is still working on the current task.`, true);
  }
  if (!session.connection || !session.nativeSessionId) {
    throw new AdapterError('unknown_session', `This ${ctx.displayName} conversation is not ready yet.`, true);
  }
  session.prompting = true;
  session.activeExecTurnId = context?.execTurnId ?? null;
  session.activeTurnSettled = false;
  session.syntheticTurnError = null;
  session.turnOutputObserved = false;
  const turnId = nextAcpEventId(session, 'turn');
  session.activeTurnId = turnId;
  try {
    const selectedModel = session.modelId ? session.models.get(session.modelId) : undefined;
    if (session.thoughtConfigId) {
      session.currentEffort = await applyAcpTurnEffort({
        client: session.connection.client,
        sessionId: session.nativeSessionId,
        thoughtConfigId: session.thoughtConfigId,
        currentEffort: session.currentEffort,
        requestedEffort: context?.effort,
        allowedEfforts: selectedModel?.efforts,
        readOnly: session.readOnlyContext,
      });
    } else if (
      context?.effort
      && context.effort !== session.currentEffort
      && session.applySessionEffort
    ) {
      await session.applySessionEffort(context.effort);
    }
    await emitAcpDurableEvent(ctx, session, `${turnId}:started`, {
      kind: 'turn',
      nativeTurnId: turnId,
      status: 'started',
    });
  } catch (error) {
    if (session.readOnlyContext) {
      session.closed = true;
      await ctx.closeSession(session).catch(() => { /* Retain an uncertain physical owner for explicit close. */ });
    }
    session.prompting = false;
    session.activeTurnId = null;
    session.activeExecTurnId = null;
    session.activeTurnSettled = true;
    throw toAcpAdapterError(error, ctx.displayName, `${ctx.displayName} could not start that task.`);
  }
  emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'phase-working'), {
    kind: 'phase_changed',
    phase: 'working',
  });
  const text = session.toolFree ? exactText : browserPromptPreamble(exactText, session.execMcp, session.steered);
  session.steered = true;
  const runPrompt = async () => {
    if (!session.connection || !session.nativeSessionId) {
      throw new AdapterError('unknown_session', `This ${ctx.displayName} conversation is not ready yet.`, true);
    }
    try {
      return await session.connection.client.prompt({
        sessionId: session.nativeSessionId,
        prompt: [{ type: 'text', text }],
      });
    } catch (error) {
      if (
        !session.turnOutputObserved
        && !session.activeTurnSettled
        && !session.closed
        && session.recoverPromptConnection
        && await session.recoverPromptConnection(error)
        && session.connection
        && session.nativeSessionId
      ) {
        return session.connection.client.prompt({
          sessionId: session.nativeSessionId,
          prompt: [{ type: 'text', text }],
        });
      }
      throw error;
    }
  };
  void runPrompt()
    .then((result) => finishAcpPromptTurn(ctx, session, result.stopReason))
    .catch((error: unknown) => failAcpPromptTurn(ctx, session, error))
    .catch(() => ctx.closeSession(session).catch(ignoreCanvasCloseFailure(session)));
}

export async function finishAcpPromptTurn(
  ctx: AcpEventRuntimeContext,
  session: AcpPackSession,
  stopReason: string,
): Promise<void> {
  if (session.closed || session.activeTurnSettled) return;
  const syntheticError = session.syntheticTurnError;
  session.syntheticTurnError = null;
  if (syntheticError && stopReason !== 'cancelled') {
    await failAcpPromptTurn(ctx, session, new Error(syntheticError));
    return;
  }
  session.activeTurnSettled = true;
  session.prompting = false;
  const turnId = session.activeTurnId ?? nextAcpEventId(session, 'turn');
  const status = stopReason === 'cancelled' ? 'cancelled' : 'completed';
  if (session.transcriptProtocol === 'v2') {
    await ctx.transcriptMapper.completeMessages(session, session.transcriptState);
  } else {
    for (const [itemId, text] of session.assistantText) {
      emitAcpSessionEvent(ctx, session, `message:${itemId}:completed`, {
        kind: 'message_completed',
        itemId,
        text,
      });
    }
    session.assistantText.clear();
  }
  await emitAcpDurableEvent(ctx, session, `${turnId}:${status}`, {
    kind: 'turn',
    nativeTurnId: turnId,
    status,
  });
  session.activeTurnId = null;
  session.activeExecTurnId = null;
  emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'phase-idle'), {
    kind: 'phase_changed',
    phase: 'idle',
  });
}

export async function failAcpPromptTurn(
  ctx: AcpEventRuntimeContext,
  session: AcpPackSession,
  error: unknown,
): Promise<void> {
  if (session.activeTurnSettled) return;
  session.activeTurnSettled = true;
  session.prompting = false;
  const failure = toAcpAdapterError(error, ctx.displayName, `${ctx.displayName} could not complete that task.`);
  const turnId = session.activeTurnId ?? nextAcpEventId(session, 'turn');
  if (session.transcriptProtocol === 'v2') {
    await ctx.transcriptMapper.completeMessages(session, session.transcriptState).catch(() => undefined);
  }
  await emitAcpDurableEvent(ctx, session, nextAcpEventId(session, 'error'), {
    kind: 'error',
    failure: { code: failure.code, message: failure.message, retryable: failure.retryable },
  });
  await emitAcpDurableEvent(ctx, session, `${turnId}:failed`, {
    kind: 'turn',
    nativeTurnId: turnId,
    status: 'failed',
  });
  session.activeTurnId = null;
  session.activeExecTurnId = null;
  emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'phase-failed'), {
    kind: 'phase_changed',
    phase: 'failed',
  });
}

export function handleAcpUnexpectedClose(
  ctx: AcpEventRuntimeContext,
  sessions: Map<string, AcpPackSession>,
  session: AcpPackSession,
): void {
  if (session.closed) return;
  const wasPrompting = session.prompting && !session.activeTurnSettled;
  const strandedTurnId = session.activeTurnId;
  session.closed = true;
  session.prompting = false;
  if (!isCanvasSession(session)) {
    void closeCanvasOwner(session, ctx.displayName).then(() => {
      if (sessions.get(session.sessionId) === session) sessions.delete(session.sessionId);
    }).catch(() => { /* An uncertain physical owner stays registered for explicit close. */ });
  }
  for (const pending of session.pendingPermissions.values()) {
    pending.resolve({ outcome: { outcome: 'cancelled' } });
  }
  session.pendingPermissions.clear();

  if (wasPrompting && strandedTurnId) {
    session.activeTurnSettled = true;
    void (async () => {
      if (session.transcriptProtocol === 'v2') {
        await ctx.transcriptMapper.completeMessages(session, session.transcriptState).catch(() => undefined);
      }
      await emitAcpDurableEvent(ctx, session, nextAcpEventId(session, 'error'), {
        kind: 'error',
        failure: {
          code: 'native_protocol_error',
          message: `${ctx.displayName} stopped unexpectedly. Send your task again to restart it.`,
          retryable: true,
        },
      }).catch(() => undefined);
      await emitAcpDurableEvent(ctx, session, `${strandedTurnId}:failed`, {
        kind: 'turn',
        nativeTurnId: strandedTurnId,
        status: 'failed',
      }).catch(() => undefined);
      session.activeTurnId = null;
      session.activeExecTurnId = null;
      emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'phase-failed'), {
        kind: 'phase_changed',
        phase: 'failed',
      });
    })();
    return;
  }

  session.activeTurnId = null;
  session.activeExecTurnId = null;
  emitAcpSessionEvent(
    ctx,
    session,
    nextAcpEventId(session, 'error'),
    {
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: `${ctx.displayName} stopped unexpectedly. Send your task again to restart it.`,
        retryable: true,
      },
    },
    undefined,
    'process_exit',
  );
  emitAcpSessionEvent(ctx, session, nextAcpEventId(session, 'phase-failed'), {
    kind: 'phase_changed',
    phase: 'failed',
  });
}
