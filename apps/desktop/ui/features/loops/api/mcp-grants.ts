import { invokeOnHost, type LoopMcpGrant } from '../../../platform/tauri/hosts.js';
import type { UserMcpServer, UserMcpServersSnapshot } from '../../../platform/tauri/user-mcp-servers.js';

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeGrant(raw: unknown, serversById: ReadonlyMap<string, UserMcpServer>): LoopMcpGrant | null {
  const obj = asObject(raw);
  if (!obj) return null;
  const id = typeof obj.id === 'string' ? obj.id : '';
  const loopId = typeof obj.loopId === 'string' ? obj.loopId : '';
  const serverId = typeof obj.serverId === 'string' ? obj.serverId : '';
  if (!id || !serverId) return null;
  const server = serversById.get(serverId);
  const rawType = obj.serverType ?? obj.transport;
  const serverType: 'stdio' | 'http' = rawType === 'http' ? 'http' : (server?.type ?? 'stdio');
  const serverName = typeof obj.serverName === 'string' && obj.serverName.trim()
    ? obj.serverName
    : (server?.name ?? serverId);
  const grantedAtMs = typeof obj.grantedAtMs === 'number'
    ? obj.grantedAtMs
    : typeof obj.updatedAtMs === 'number'
      ? obj.updatedAtMs
      : typeof obj.createdAtMs === 'number'
        ? obj.createdAtMs
        : 0;
  const revokedAtMs = typeof obj.revokedAtMs === 'number' ? obj.revokedAtMs : null;
  const version = typeof obj.version === 'number' ? obj.version : 1;
  return {
    id,
    loopId,
    serverId,
    serverName,
    serverType,
    grantedAtMs,
    revokedAtMs,
    version,
  };
}

export async function listHostUserMcpServers(hostId: string): Promise<UserMcpServer[]> {
  const snapshot = await invokeOnHost<UserMcpServersSnapshot>(hostId, 'user_mcp_server_list', {});
  return Array.isArray(snapshot?.servers) ? snapshot.servers.filter((server) => server.enabled) : [];
}

export async function listLoopMcpGrants(
  hostId: string,
  loopId: string,
  servers: readonly UserMcpServer[] = [],
): Promise<LoopMcpGrant[]> {
  const response = await invokeOnHost<unknown>(hostId, 'loop_mcp_grant_list', { loop_id: loopId });
  const list = Array.isArray(response)
    ? response
    : Array.isArray(asObject(response)?.grants)
      ? (asObject(response)!.grants as unknown[])
      : [];
  const serversById = new Map(servers.map((server) => [server.id, server]));
  return list
    .map((entry) => normalizeGrant(entry, serversById))
    .filter((grant): grant is LoopMcpGrant => grant !== null);
}

export function loopMcpGrantPayload(server: UserMcpServer) {
  return {
    server_id: server.id,
    transport: server.type,
    endpoint_or_command: server.type === 'http' ? (server.url ?? '') : (server.command ?? ''),
    args: server.args ?? [],
    allowed_effects: [],
  };
}

export async function upsertLoopMcpGrant(
  hostId: string,
  loopId: string,
  server: UserMcpServer,
  existing?: LoopMcpGrant | null,
): Promise<void> {
  await invokeOnHost(hostId, 'loop_mcp_grant_upsert', {
    loop_id: loopId,
    ...loopMcpGrantPayload(server),
    ...(existing ? { expected_version: existing.version } : {}),
  });
}

export async function revokeLoopMcpGrant(
  hostId: string,
  loopId: string,
  serverId: string,
  expectedVersion?: number,
): Promise<void> {
  await invokeOnHost(hostId, 'loop_mcp_grant_revoke', {
    loop_id: loopId,
    server_id: serverId,
    ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
  });
}
