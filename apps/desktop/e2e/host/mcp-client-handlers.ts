import { mcpClientCreateRequest, mcpClientConnectionRequest, mcpClientConfigRequest } from '../contracts/mcp-client-schemas.js';
import type { McpClientConnection, McpToolset } from '../../ui/platform/tauri/mcp-clients.js';
import { MCP_TOOLSETS } from '../../ui/platform/tauri/mcp-clients.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

/** In-memory authority for Settings E2E. The real daemon owns storage and secrets. */
export function registerMcpClientHandlers(host: PlaywrightTauriHost): void {
  const connections = new Map<string, McpClientConnection>();
  let nextId = 0;
  host.registerHandler('mcp_client_list', () => [...connections.values()].map((record) => ({ ...record })));
  host.registerHandler('mcp_client_create', (args) => {
    mcpClientCreateRequest(args, 'mcp_client_create');
    const thread = host.state.workspace.threads.find((candidate) => candidate.id === args.thread_id
      && candidate.repositoryId === args.project_id && candidate.state === 'active');
    const toolsets = args.toolsets;
    if (!thread || typeof args.label !== 'string' || !args.label.trim() || !Array.isArray(toolsets)
      || toolsets.length === 0 || toolsets.some((value) => !MCP_TOOLSETS.includes(value as McpToolset))
      || !Number.isInteger(args.expires_in_days) || Number(args.expires_in_days) < 1 || Number(args.expires_in_days) > 30) {
      throw new Error('Choose a registered checkout and valid connection permissions.');
    }
    const record: McpClientConnection = {
      connectionId: `mcp-client-${++nextId}`, label: args.label, projectId: thread.repositoryId, threadId: thread.id,
      workspacePath: thread.worktreePath, toolsets: toolsets as McpToolset[],
      allowWrite: args.allow_write === true, allowExternal: args.allow_external === true,
      allowPersonalMemory: args.allow_personal_memory === true,
      expiresAt: Date.now() + Number(args.expires_in_days) * 86_400_000,
      revokedAt: null, status: 'active', activeSessions: 0,
    };
    connections.set(record.connectionId, record);
    return { ...record };
  });
  host.registerHandler('mcp_client_revoke', (args) => {
    mcpClientConnectionRequest(args, 'mcp_client_revoke');
    const record = connections.get(String(args.connection_id));
    if (!record) throw new Error('Connection not found.');
    record.revokedAt = Date.now();
    record.status = 'revoked';
    record.activeSessions = 0;
    return null;
  });
  host.registerHandler('mcp_client_config', (args) => {
    mcpClientConfigRequest(args, 'mcp_client_config');
    const record = connections.get(String(args.connection_id));
    if (!record || record.status !== 'active') throw new Error('Connection is no longer active.');
    return { config: JSON.stringify({ mcpServers: { exec: { command: '/Applications/Exec.app/Contents/MacOS/exec-mcp',
      args: ['--connection', record.connectionId, '--workspace', record.workspacePath, '--toolsets', record.toolsets.join(','),
        ...(!record.allowWrite ? ['--read-only'] : [])],
    } } }, null, 2) };
  });
  for (const name of ['authorize_mcp_tool', 'retain_mcp_work', 'finish_mcp_work']) {
    host.registerHandler(name, () => { throw new Error('Native app authorization is required.'); });
  }
}
