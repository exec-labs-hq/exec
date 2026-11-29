import { invokeFinite } from './client.js';
import { invokeOnHost, isRemoteHostId } from './hosts.js';

export const USER_MCP_AGENTS = [
  { value: 'claude_code', label: 'Claude Code', kind: 'managed', http: true },
  { value: 'codex', label: 'Codex', kind: 'managed', http: true },
  { value: 'opencode', label: 'OpenCode', kind: 'managed', http: true },
  { value: 'copilot', label: 'Copilot', kind: 'managed', http: false },
  { value: 'kimi_code', label: 'Kimi Code', kind: 'managed', http: false },
  { value: 'grok_build', label: 'Grok Build', kind: 'managed', http: false },
  { value: 'antigravity_cli', label: 'Antigravity', kind: 'managed', http: false },
  { value: 'cursor', label: 'Cursor', kind: 'managed', http: false },
  { value: 'muse_code', label: 'Muse Code', kind: 'managed', http: false },
  { value: 'hermes', label: 'Hermes', kind: 'managed', http: false },
  { value: 'omp', label: 'OMP', kind: 'managed', http: false },
  { value: 'terminal:curated:copilot', label: 'Copilot', kind: 'terminal', http: true },
] as const;

/** Saved credentials are write-only. Lists contain their names, never values. */
export interface UserMcpServer {
  id: string;
  name: string;
  harnessId: string;
  enabled: boolean;
  type: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
}
export interface UserMcpServersSnapshot { revision: number; servers: UserMcpServer[] }
export interface UserMcpServerInput extends Omit<UserMcpServer, 'id' | 'envKeys' | 'headerKeys'> {
  id?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export const listUserMcpServers = (hostId?: string): Promise<UserMcpServersSnapshot> =>
  hostId && isRemoteHostId(hostId)
    ? invokeOnHost<UserMcpServersSnapshot>(hostId, 'user_mcp_server_list', {})
    : invokeFinite('user_mcp_server_list');

export const saveUserMcpServer = (
  revision: number,
  server: UserMcpServerInput,
  hostId?: string,
): Promise<UserMcpServersSnapshot> => {
  const payload = {
    expected_revision: revision, name: server.name, harness_id: server.harnessId,
    enabled: server.enabled, type: server.type,
    ...(server.id === undefined ? {} : { id: server.id }),
    ...(server.command === undefined ? {} : { command: server.command }),
    ...(server.args === undefined ? {} : { args: server.args }),
    ...(server.url === undefined ? {} : { url: server.url }),
    ...(server.env === undefined ? {} : { env: server.env }),
    ...(server.headers === undefined ? {} : { headers: server.headers }),
  };
  return hostId && isRemoteHostId(hostId)
    ? invokeOnHost<UserMcpServersSnapshot>(hostId, 'user_mcp_server_upsert', payload)
    : invokeFinite('user_mcp_server_upsert', payload);
};

export const removeUserMcpServer = (
  revision: number,
  id: string,
  hostId?: string,
): Promise<UserMcpServersSnapshot> => {
  const payload = { expected_revision: revision, id };
  return hostId && isRemoteHostId(hostId)
    ? invokeOnHost<UserMcpServersSnapshot>(hostId, 'user_mcp_server_remove', payload)
    : invokeFinite('user_mcp_server_remove', payload);
};

/** Clears a saved-tools registry that cannot be read. The native side refuses a readable one. */
export const resetUserMcpServers = (hostId?: string): Promise<UserMcpServersSnapshot> =>
  hostId && isRemoteHostId(hostId)
    ? invokeOnHost<UserMcpServersSnapshot>(hostId, 'user_mcp_server_reset', {})
    : invokeFinite('user_mcp_server_reset');
