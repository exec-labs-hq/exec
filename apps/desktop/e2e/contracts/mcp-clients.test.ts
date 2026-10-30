import { expect, test } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { validateCommandResponse } from './dto-validators.js';
import type { McpClientConnection } from '../../ui/platform/tauri/mcp-clients.js';

test('connection management has strict public DTOs and invalidates config after revoke', async () => {
  const host = new PlaywrightTauriHost();
  try {
    const thread = host.state.workspace.threads.find((item) => item.state === 'active')!;
    const connection = await host.invoke('console', 'mcp_client_create', {
      label: 'Cursor project', project_id: thread.repositoryId, thread_id: thread.id,
      toolsets: ['browser'], allow_write: false, allow_external: false, allow_personal_memory: false, expires_in_days: 30,
    }) as McpClientConnection;
    validateCommandResponse('mcp_client_create', connection);
    expect(() => validateCommandResponse('mcp_client_create', { ...connection, credential: 'secret' })).toThrow();
    const config = await host.invoke('console', 'mcp_client_config', { connection_id: connection.connectionId, client: 'cursor' });
    validateCommandResponse('mcp_client_config', config);
    expect(JSON.stringify(config)).not.toContain('credential');
    expect(JSON.stringify(config)).not.toContain('token');
    expect(JSON.stringify(config)).toContain('--connection');
    await expect(host.invoke('console', 'mcp_client_revoke', { connectionId: connection.connectionId })).rejects.toThrow();
    await host.invoke('console', 'mcp_client_revoke', { connection_id: connection.connectionId });
    const listed = await host.invoke('console', 'mcp_client_list');
    validateCommandResponse('mcp_client_list', listed);
    expect(listed).toMatchObject([{ status: 'revoked', activeSessions: 0 }]);
    await expect(host.invoke('console', 'mcp_client_config', { connection_id: connection.connectionId, client: 'cursor' })).rejects.toThrow();
    for (const name of ['authorize_mcp_tool', 'retain_mcp_work', 'finish_mcp_work']) {
      await expect(host.invoke('console', name, { call_id: 'test' })).rejects.toThrow();
    }
  } finally { await host.dispose(); }
});
