import type { AcknowledgedResult } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import {
  CanvasSessionShapeError,
  closeCanvasHarnessSession,
  createCanvasHarnessSession,
  respondCanvasHarnessRequest,
  sendCanvasHarnessText,
} from '../../../../platform/tauri/harness/canvases.js';
import type { TurnScope } from '../../../conversations/transcript/agent-turn/public.js';

/** What the lifecycle knows about the native session, captured before any cleanup can run. */
export interface ScopeOwner {
  sessionId: string | null;
  runId: string | null;
  /** True after native returned the correlated logical close acknowledgment (contracts 12.4.1). It is not evidence that the agent process or its descendants exited; only a native witness proves that. */
  closed: boolean;
  /** True once the first native send was requested; it is never requested twice. */
  sent: boolean;
}

export interface ScopePorts {
  threadId: string;
  projectId: string;
  effort: string | null;
  /** Account, native retirement and exact owner are all still current. */
  authority: () => boolean;
  /** Account and native retirement epoch unchanged: closing this owner's own session is still permitted. */
  allowClose: () => boolean;
  /** Authority plus: not stopped, and the exact tab still exists. */
  mayPrompt: () => boolean;
  /** Build (once) the turn prompt for this native run id. */
  prompt: (runId: string) => string;
  /** The run id and session now exist; the lifecycle binds its signal owner here, before any send. */
  onBound: (runId: string, sessionId: string) => void;
}

export const STOPPED_BEFORE_PROMPT = 'Stopped before the agent started.';

const identity = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/**
 * Adapts the Canvas session commands to the existing turn scope, so startAgentTurn is reused
 * unchanged. This adapter alone observes create and close results: the lifecycle never assumes
 * a session is closed because a shared helper stopped listening.
 */
export function canvasTurnScope(ports: ScopePorts): {
  scope: TurnScope;
  owner: ScopeOwner;
  /** Close the captured session once; resolves only after native acknowledged it. */
  closeNow: () => Promise<void>;
} {
  const owner: ScopeOwner = { sessionId: null, runId: null, closed: false, sent: false };
  const close = async (sessionId: string): Promise<AcknowledgedResult> => {
    // After account retirement native owns cleanup: make no cross-account call and claim no closure.
    if (!ports.allowClose()) throw new Error(STOPPED_BEFORE_PROMPT);
    const ack = await closeCanvasHarnessSession(ports.threadId, ports.projectId, sessionId);
    owner.closed = true;
    return ack;
  };
  const scope: TurnScope = {
    create: async (harnessId, modelId) => {
      let started;
      try {
        started = await createCanvasHarnessSession(ports.threadId, ports.projectId, harnessId, modelId);
      } catch (error) {
        // Capture the validated owner id before anything can try to clean it up.
        if (error instanceof CanvasSessionShapeError && identity(error.sessionId)) owner.sessionId = error.sessionId;
        throw error;
      }
      const sessionId = started.ready.binding.sessionId;
      owner.sessionId = identity(sessionId) ? sessionId : null;
      if (!owner.sessionId || !identity(started.runId)) throw new CanvasSessionShapeError(owner.sessionId);
      owner.runId = started.runId;
      if (!ports.authority()) throw new Error(STOPPED_BEFORE_PROMPT);
      ports.onBound(started.runId, owner.sessionId);
      return started.ready;
    },
    send: async (sessionId, _text) => {
      if (owner.sent || !owner.runId || !ports.mayPrompt()) throw new Error(STOPPED_BEFORE_PROMPT);
      owner.sent = true;
      return sendCanvasHarnessText(ports.threadId, ports.projectId, sessionId, ports.prompt(owner.runId), ports.effort);
    },
    respond: (sessionId, requestId, response) =>
      respondCanvasHarnessRequest(ports.threadId, ports.projectId, sessionId, requestId, response),
    close,
  };
  const closeNow = async (): Promise<void> => {
    if (owner.closed || !owner.sessionId) return;
    await close(owner.sessionId);
  };
  return { scope, owner, closeNow };
}
