import type { Query } from '@anthropic-ai/claude-agent-sdk';
import { AdapterError } from '../../adapter.js';
import { claudeMcpServers, type ExecMcpServer } from '../../mcp/execMcpServer.js';

/** Attach credentials over the SDK control pipe, never its initial argv. */
export async function attachClaudeCanvasMcp(
  query: Pick<Query, 'setMcpServers' | 'mcpServerStatus'>,
  server: ExecMcpServer,
): Promise<void> {
  if (!server.canvasOnly || !server.name ||
      typeof query.setMcpServers !== 'function' ||
      typeof query.mcpServerStatus !== 'function') throw unavailable();
  try {
    const prior = await query.mcpServerStatus();
    if (!Array.isArray(prior) || prior.length !== 0) throw unavailable();
    const result = await query.setMcpServers(claudeMcpServers(server));
    if (!result || !Array.isArray(result.added) ||
        !result.added.includes(server.name) || !result.errors ||
        typeof result.errors !== 'object' || Array.isArray(result.errors) ||
        Object.keys(result.errors).length !== 0) throw unavailable();
    const current = await query.mcpServerStatus();
    if (!Array.isArray(current) || current.length !== 1 ||
        current[0]?.name !== server.name || current[0].status !== 'connected') {
      throw unavailable();
    }
  } catch {
    // Vendor errors and status configuration can contain the session credential.
    throw unavailable();
  }
}

function unavailable(): AdapterError {
  return new AdapterError('unsupported_capability',
    'Claude Code could not connect Canvas tools. Try again.');
}
