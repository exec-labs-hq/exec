/**
 * Mid-turn and boundary injection dispatch for `session.inject` (`O4.1`).
 */

import { AdapterError, type AdapterSession, type HarnessAdapter } from './adapter.js';
import type {
  HarnessCapabilities,
  SessionInjectRequest,
  SessionInjectedResult,
} from './protocol.js';
import type { ActiveTurnState } from './turnSettlement.js';

export interface InjectableSessionView {
  readonly adapter: HarnessAdapter;
  readonly session: AdapterSession;
  readonly capabilities: HarnessCapabilities;
  readonly activeTurn: ActiveTurnState | null;
  readonly restrictedOutput: unknown;
}

export async function dispatchSessionInject(
  bound: InjectableSessionView,
  request: SessionInjectRequest,
): Promise<SessionInjectedResult> {
  if (bound.restrictedOutput) {
    throw new AdapterError(
      'unsupported_capability',
      'Private lesson writers cannot receive injected messages.',
    );
  }
  const midTurn = bound.capabilities.midTurnInput ?? 'none';
  if (midTurn === 'none' || !bound.adapter.inject) {
    return {
      op: 'session.injected',
      sessionId: request.sessionId,
      injected: false,
      delivered: false,
      reason: 'unsupported',
    };
  }
  if (!bound.activeTurn) {
    return {
      op: 'session.injected',
      sessionId: request.sessionId,
      injected: false,
      delivered: false,
      reason: 'no_active_turn',
    };
  }
  if (
    request.expectedTurnId !== undefined
    && request.expectedTurnId !== bound.activeTurn.execTurnId
  ) {
    return {
      op: 'session.injected',
      sessionId: request.sessionId,
      injected: false,
      delivered: false,
      reason: 'turn_mismatch',
    };
  }
  const outcome = await bound.adapter.inject(bound.session, request.text, {
    ...(request.expectedTurnId !== undefined
      ? { expectedTurnId: request.expectedTurnId }
      : {}),
    ...(request.interrupt !== undefined ? { interrupt: request.interrupt } : {}),
  });
  return outcome.injected
    ? { op: 'session.injected', sessionId: request.sessionId, injected: true, delivered: true }
    : {
        op: 'session.injected',
        sessionId: request.sessionId,
        injected: false,
        delivered: false,
        reason: outcome.reason,
      };
}
