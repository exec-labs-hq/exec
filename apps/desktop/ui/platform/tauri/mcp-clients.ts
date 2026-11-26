import { invokeFinite } from './client.js';

export const MCP_TOOLSETS = ['browser', 'computer', 'canvas', 'video', 'artifacts', 'memory', 'swarm'] as const;
export type McpToolset = typeof MCP_TOOLSETS[number];
export type McpConfigClient = 'generic' | 'cursor' | 'vscode' | 'claude_code' | 'zed' | 'windsurf' | 'antigravity';
export interface McpClientApproval {
  label: string;
  projectId: string;
  threadId: string;
  toolsets: McpToolset[];
  allowWrite: boolean;
  allowExternal: boolean;
  allowPersonalMemory: boolean;
  expiresInDays: number;
}
export interface McpClientConnection extends Omit<McpClientApproval, 'expiresInDays'> {
  connectionId: string;
  workspacePath: string;
  expiresAt: number;
  revokedAt: number | null;
  status: 'active' | 'expired' | 'revoked' | 'needs_approval';
  activeSessions: number;
}

export const listMcpClients = (): Promise<McpClientConnection[]> => invokeFinite('mcp_client_list');
export const createMcpClient = (approval: McpClientApproval): Promise<McpClientConnection> =>
  invokeFinite('mcp_client_create', {
    label: approval.label, project_id: approval.projectId, thread_id: approval.threadId,
    toolsets: approval.toolsets, allow_write: approval.allowWrite, allow_external: approval.allowExternal,
    allow_personal_memory: approval.allowPersonalMemory, expires_in_days: approval.expiresInDays,
  });
export const revokeMcpClient = (connectionId: string): Promise<void> =>
  invokeFinite('mcp_client_revoke', { connection_id: connectionId });
export const mcpClientConfig = (connectionId: string, client: McpConfigClient): Promise<{ config: string }> =>
  invokeFinite('mcp_client_config', { connection_id: connectionId, client });
