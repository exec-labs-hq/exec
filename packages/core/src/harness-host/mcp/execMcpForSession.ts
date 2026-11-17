import { createHash } from 'node:crypto';
import type { CreateSessionRequest } from '../adapter.js';
import { customMcpForSession } from './customMcpConfig.js';
import { canvasMcpServer } from './canvasMcpServer.js';
import { execMcpFromEnv, type ExecMcpServer } from './execMcpServer.js';

type SessionInput = Pick<CreateSessionRequest,
  'sessionId' | 'worktreePath' | 'sessionMode' | 'mcpToken' | 'customMcpConfig' | 'filePolicy'>;

/** Construct once at session admission; retain for vendor shaping and instructions. */
export function execMcpForSession(
  request: SessionInput,
  harnessId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ExecMcpServer | null | undefined {
  customMcpForSession(request, harnessId);
  if (request.sessionMode === 'tool_free_output') return null;
  const options = { workspacePath: request.worktreePath, harnessId, token: request.mcpToken };
  if (request.sessionMode === 'canvas_scoped') {
    return canvasMcpServer(request.sessionId, { ...options, token: request.mcpToken ?? '' }, env);
  }
  const server = execMcpFromEnv(env, options);
  // These vendors prefer or protect a saved `exec` server over this session's descriptor.
  if (server && (harnessId === 'antigravity_cli' || harnessId === 'copilot')) {
    const identity = createHash('sha256').update(request.sessionId).digest('hex').slice(0, 24);
    return { ...server, name: `exec_${identity}` };
  }
  return server;
}
