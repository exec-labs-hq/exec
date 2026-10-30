import type { Query } from '@anthropic-ai/claude-agent-sdk';
import { AdapterError, type CreateSessionRequest } from '../../adapter.js';
import { customClaudeMcp } from '../../mcp/customMcpShapes.js';
import { claudeMcpServers, type ExecMcpServer } from '../../mcp/execMcpServer.js';

/** Tokenless sessions retain their existing launch; Canvas has its stricter path. */
export function usesPrivateClaudeMcp(request: CreateSessionRequest, execMcp: ExecMcpServer | null | undefined): boolean {
  return !execMcp?.canvasOnly && (request.customMcpConfig !== undefined || execMcp?.token !== undefined);
}

/** Initial SDK descriptors become argv; dynamic descriptors use its private control pipe. */
export async function attachClaudeCustomMcp(
  query: Pick<Query, 'setMcpServers' | 'mcpServerStatus'>,
  request: CreateSessionRequest,
  execMcp: ExecMcpServer | null | undefined,
): Promise<void> {
  const servers = { ...customClaudeMcp(request), ...claudeMcpServers(execMcp) };
  const names = Object.keys(servers);
  if (!names.length) return;
  try {
    if (typeof query.setMcpServers !== 'function' || typeof query.mcpServerStatus !== 'function') throw unavailable();
    const result = await query.setMcpServers(servers);
    if (!result || !Array.isArray(result.added) ||
      names.some((name) => !result.added.includes(name)) || !result.errors ||
      typeof result.errors !== 'object' || Array.isArray(result.errors) ||
      Object.keys(result.errors).length !== 0) throw unavailable();
    const status = await query.mcpServerStatus();
    if (!Array.isArray(status) || names.some((name) => {
      const matching = status.filter((server) => server?.name === name);
      return matching.length !== 1 || matching[0]?.status !== 'connected';
    })) throw unavailable();
  } catch {
    // Status objects and vendor exceptions may echo configured credentials.
    throw unavailable();
  }
}

function unavailable(): AdapterError {
  return new AdapterError('native_protocol_error',
    'Claude Code could not connect the configured tools. Check their settings and try again.', true);
}
