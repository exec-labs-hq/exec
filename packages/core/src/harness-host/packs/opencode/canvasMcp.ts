import { AdapterError } from '../../adapter.js';
import type { ExecMcpServer } from '../../mcp/execMcpServer.js';
import { execMcpChildEnvironment } from '../../mcp/execMcpServer.js';
import type { OpenCodeConnection } from '../../transport/opencode.js';

/** Only this child descriptor receives the retained scoped capability. */
export async function attachOpenCodeCanvasMcp(
  connection: OpenCodeConnection,
  server: ExecMcpServer,
): Promise<void> {
  if (!server.canvasOnly || !server.name || !server.token || !connection.attachMcp) {
    throw new AdapterError('unsupported_capability', 'OpenCode could not connect its Canvas tools.', true);
  }
  await connection.attachMcp(server.name, {
    type: 'local',
    command: [server.command, '--canvas-only'],
    environment: execMcpChildEnvironment(server),
    ...(server.workspacePath ? { cwd: server.workspacePath } : {}),
  });
}
