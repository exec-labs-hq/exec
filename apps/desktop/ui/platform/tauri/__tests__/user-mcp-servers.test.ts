import { beforeEach, expect, test, vi } from 'vitest';
import { listUserMcpServers, removeUserMcpServer, resetUserMcpServers, saveUserMcpServer } from '../user-mcp-servers.js';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../client.js', () => ({ invokeFinite: invoke }));
beforeEach(() => { invoke.mockReset(); invoke.mockResolvedValue(null); });

test('uses revision-checked snake_case operations and omits unchanged credentials', async () => {
  await saveUserMcpServer(7, { id: 'server', name: 'notes', harnessId: 'codex', type: 'http', enabled: true, url: 'https://example.com/mcp' });
  expect(invoke).toHaveBeenLastCalledWith('user_mcp_server_upsert', {
    expected_revision: 7, id: 'server', name: 'notes', harness_id: 'codex', type: 'http', enabled: true, url: 'https://example.com/mcp',
  });
  await removeUserMcpServer(7, 'server');
  expect(invoke).toHaveBeenLastCalledWith('user_mcp_server_remove', { expected_revision: 7, id: 'server' });
  await listUserMcpServers();
  expect(invoke).toHaveBeenLastCalledWith('user_mcp_server_list');
  await resetUserMcpServers();
  expect(invoke).toHaveBeenLastCalledWith('user_mcp_server_reset');
});

test('preserves explicit empty credential maps instead of dropping the clear request', async () => {
  await saveUserMcpServer(7, { name: 'notes', harnessId: 'claude_code', type: 'stdio', enabled: true, command: 'node', args: ['server.js'], env: {} });
  expect(invoke).toHaveBeenLastCalledWith('user_mcp_server_upsert', expect.objectContaining({ env: {}, command: 'node', args: ['server.js'] }));
});
