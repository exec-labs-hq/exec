import { AdapterError } from '../../adapter.js';
import { EXEC_MCP_SERVER_NAME, execMcpChildEnvironment, type ExecMcpServer } from '../../mcp/execMcpServer.js';
import type { OpenCodeConnection } from '../../transport/opencode.js';

/**
 * Exec's own tools reach only their own child. OpenCode starts every MCP server with its own
 * environment, so a capability placed there would reach every saved third-party server too.
 */
export async function attachOpenCodeExecMcp(
  connection: OpenCodeConnection,
  server: ExecMcpServer,
): Promise<void> {
  if (!connection.attachMcp) {
    throw new AdapterError('unsupported_capability', 'OpenCode could not connect its Exec tools.', true);
  }
  await connection.attachMcp(EXEC_MCP_SERVER_NAME, {
    type: 'local',
    command: [server.command],
    environment: execMcpChildEnvironment(server),
  }, 'exec');
}
