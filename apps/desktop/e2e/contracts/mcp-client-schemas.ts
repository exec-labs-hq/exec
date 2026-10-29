import { array, boolean, count, id, integer, nullable, object, oneOf, text } from './schema.js';

export const mcpClientConnection = object({
  connectionId: id, label: text, projectId: id, threadId: id, workspacePath: text,
  toolsets: array(oneOf('browser', 'computer', 'canvas', 'artifacts', 'memory', 'swarm')),
  allowWrite: boolean, allowExternal: boolean, allowPersonalMemory: boolean,
  expiresAt: integer, revokedAt: nullable(integer), status: oneOf('active', 'expired', 'revoked', 'needs_approval'), activeSessions: count,
});
export const mcpClientConfig = object({ config: text });


export const mcpClientCreateRequest = object({
  label: text, project_id: id, thread_id: id,
  toolsets: array(oneOf('browser', 'computer', 'canvas', 'artifacts', 'memory', 'swarm')),
  allow_write: boolean, allow_external: boolean, allow_personal_memory: boolean, expires_in_days: count,
});
export const mcpClientConnectionRequest = object({ connection_id: id });
export const mcpClientConfigRequest = object({ connection_id: id,
  client: oneOf('generic', 'cursor', 'vscode', 'claude_code', 'zed', 'windsurf', 'antigravity'),
});
