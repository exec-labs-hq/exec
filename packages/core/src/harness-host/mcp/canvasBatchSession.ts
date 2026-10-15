/**
 * Canvas on batch harnesses that only expose a persistent `exec` MCP registration.
 *
 * The registered stub reads `EXEC_MCP_TOKEN` from its inherited environment and
 * the hub verifies a Canvas token first, so the request-issued capability in the
 * child environment alone selects the Canvas principal. Nothing is registered
 * or written; the capability exists only in this task's child.
 */

import type { ProcessResult } from '../../reliability/processSupervisor.js';
import type { CreateSessionRequest } from '../adapter.js';
import type { ChildExitOwner } from '../transport/childExitOwner.js';
import type { BatchProcessRequest } from '../transport/batch.js';
import type { SpawnFn } from '../transport/childProcessChannel.js';
import { startCanvasBatch } from './canvasBatchProcess.js';
import { execMcpForSession } from './execMcpForSession.js';
import { EXEC_MCP_SERVER_NAME, browserToolDeveloperInstructions, type ExecMcpServer } from './execMcpServer.js';

/** The validated Canvas descriptor for a canvas_scoped create, otherwise null. Throws before any process. */
export function canvasBatchServer(request: CreateSessionRequest, harnessId: string): ExecMcpServer | null {
  if (request.sessionMode !== 'canvas_scoped') return null;
  const server = execMcpForSession(request, harnessId);
  return server ?? null;
}

/** Instructions name the server the CLI actually registered, never the per-session descriptor name. */
export function canvasBatchInstructions(server: ExecMcpServer): string {
  return browserToolDeveloperInstructions({ ...server, name: EXEC_MCP_SERVER_NAME });
}

/**
 * The registered stub has no `--canvas-only` argument, so every Canvas child also carries this flag: a
 * scrubbed environment then makes the stub refuse to start instead of exposing the ordinary tools.
 */
const CANVAS_ONLY_ENV = { EXEC_MCP_CANVAS_ONLY: '1' } as const;

/** Run one task child; `hold` receives the physical owner before anything can fail. */
export function runCanvasBatch(
  request: BatchProcessRequest,
  hold: (owner: ChildExitOwner) => void,
  spawnFn?: SpawnFn,
): Promise<ProcessResult> {
  const run = startCanvasBatch({
    command: request.command, args: request.args, cwd: request.cwd, env: { ...request.env, ...CANVAS_ONLY_ENV },
    signal: request.signal, policy: request.policy,
    ...(spawnFn ? { spawnFn } : {}),
    ...(request.onStdout ? { onStdout: request.onStdout } : {}),
    ...(request.onStderr ? { onStderr: request.onStderr } : {}),
  });
  hold(run.owner);
  return run.done;
}
