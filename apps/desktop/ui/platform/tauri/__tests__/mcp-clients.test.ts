import { beforeEach, expect, test, vi } from 'vitest';
import { createMcpClient, listMcpClients, mcpClientConfig, revokeMcpClient } from '../mcp-clients.js';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../client.js', () => ({ invokeFinite: invoke }));
beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(null); });

test('management requests translate renderer models to the strict native snake_case dialect', async () => {
  await createMcpClient({ label: 'Cursor project', projectId: 'repo', threadId: 'thread', toolsets: ['browser'],
    allowWrite: true, allowExternal: true, allowPersonalMemory: false, expiresInDays: 7 });
  expect(invoke).toHaveBeenLastCalledWith('mcp_client_create', {
    label: 'Cursor project', project_id: 'repo', thread_id: 'thread', toolsets: ['browser'],
    allow_write: true, allow_external: true, allow_personal_memory: false, expires_in_days: 7,
  });
  await revokeMcpClient('connection');
  expect(invoke).toHaveBeenLastCalledWith('mcp_client_revoke', { connection_id: 'connection' });
  await mcpClientConfig('connection', 'cursor');
  expect(invoke).toHaveBeenLastCalledWith('mcp_client_config', { connection_id: 'connection', client: 'cursor' });
  await listMcpClients();
  expect(invoke).toHaveBeenLastCalledWith('mcp_client_list');
});
