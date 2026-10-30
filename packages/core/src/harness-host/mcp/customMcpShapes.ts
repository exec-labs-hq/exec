/** Vendor-owned configuration shapes, without global configuration mutations. */
import { AdapterError } from '../adapter.js';
import { customMcpForSession, type CustomMcpServer } from './customMcpConfig.js';
import type { CreateSessionRequest } from '../adapter.js';
import type { JsonObject } from '../transport/jsonRpc.js';
import type { OpenCodeMcpConfig } from '../transport/opencode.js';
import type * as acp from '@agentclientprotocol/sdk';
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';

export function customClaudeMcp(request: CreateSessionRequest): Record<string, McpServerConfig> {
  return Object.fromEntries(customMcpForSession(request, 'claude_code').map((server) => [server.name,
    server.type === 'stdio'
      ? { type: 'stdio', command: server.command, args: server.args, env: server.env }
      : { type: 'http', url: server.url, headers: server.headers },
  ]));
}

/** Private thread/start and thread/resume control messages keep secrets out of argv. */
export function customCodexMcp(request: CreateSessionRequest): JsonObject | undefined {
  const servers = customMcpForSession(request, 'codex');
  if (!servers.length) return undefined;
  return { mcp_servers: Object.fromEntries(servers.map((server) => [server.name, codexServer(server)])) };
}

function codexServer(server: CustomMcpServer): JsonObject {
  if (server.type === 'stdio') return { command: server.command, args: server.args, env: server.env };
  return { url: server.url, http_headers: server.headers };
}

/** ACP agents must support stdio. Remote support requires future negotiated capabilities. */
export function customAcpMcp(request: CreateSessionRequest, harnessId: string): acp.McpServerStdio[] {
  return customMcpForSession(request, harnessId).map((server) => {
    if (server.type !== 'stdio') throw invalid();
    return { name: server.name, command: server.command, args: server.args,
      env: Object.entries(server.env).map(([name, value]) => ({ name, value })) };
  });
}

/** OpenCode receives each server through its private authenticated API, not its environment. */
export function customOpenCodeServers(request: CreateSessionRequest): { name: string; config: OpenCodeMcpConfig }[] {
  return customMcpForSession(request, 'opencode').map((server) => ({ name: server.name,
    config: server.type === 'stdio'
      ? { type: 'local', command: [server.command, ...server.args], environment: server.env }
      : { type: 'remote', url: server.url, headers: server.headers, oauth: false },
  }));
}

function invalid(): AdapterError {
  return new AdapterError('invalid_request', 'The connected tools configuration is invalid.');
}
