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
  return request.sessionMode === 'canvas_scoped'
    ? canvasMcpServer(request.sessionId, { ...options, token: request.mcpToken ?? '' }, env)
    : execMcpFromEnv(env, options);
}
