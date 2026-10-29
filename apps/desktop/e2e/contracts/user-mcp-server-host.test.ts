import { expect, it } from 'vitest';
import type { UserMcpServersSnapshot } from '../../ui/platform/tauri/user-mcp-servers.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

const server = { name: 'docs', harness_id: 'codex', enabled: true, type: 'stdio', command: 'npx', args: ['docs-mcp'] };
it('keeps terminal Copilot distinct and disallows credentials in its URL query', async () => {
  const host = new PlaywrightTauriHost();
  const input = { expected_revision: 0, name: 'docs', harness_id: 'terminal:curated:copilot',
    enabled: true, type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'terminal-secret' } };
  try {
    await expect(host.invoke('console', 'user_mcp_server_upsert', { ...input, url: input.url + '?token=secret' })).rejects.toMatchObject({ code: 'invalid_mcp_settings' });
    const saved = await host.invoke('console', 'user_mcp_server_upsert', input);
    expect(saved).toMatchObject({ revision: 1, servers: [{ harnessId: 'terminal:curated:copilot', headerKeys: ['Authorization'] }] });
    expect(JSON.stringify(saved)).not.toContain('terminal-secret');
    await expect(host.invoke('console', 'user_mcp_server_upsert', { ...input, expected_revision: 1, harness_id: 'copilot' })).rejects.toThrow();
  } finally { await host.dispose(); }
});
it('models server settings revisions and write-only credential metadata without returning secrets', async () => {
  const host = new PlaywrightTauriHost();
  const save = (args: Record<string, unknown>) => host.invoke('console', 'user_mcp_server_upsert', args) as Promise<UserMcpServersSnapshot>;
  try {
    expect(await host.invoke('console', 'user_mcp_server_list')).toEqual({ revision: 0, servers: [] });
    const created = await save({ ...server, expected_revision: 0, env: { API_KEY: 'private-marker' } });
    const id = created.servers[0]!.id;
    expect(created).toMatchObject({ revision: 1, servers: [{ envKeys: ['API_KEY'], headerKeys: [] }] });
    expect(JSON.stringify(created)).not.toContain('private-marker');
    await expect(save({ ...server, id, expected_revision: 0 })).rejects.toMatchObject({ code: 'user_mcp_conflict' });
    const disabled = await save({ ...server, id, expected_revision: 1, enabled: false });
    expect(disabled.servers[0]).toMatchObject({ enabled: false, envKeys: ['API_KEY'] });
    disabled.servers[0]!.envKeys.push('not-stored');
    expect(await host.invoke('console', 'user_mcp_server_list')).toEqual({ revision: 2, servers: [{ ...disabled.servers[0], envKeys: ['API_KEY'] }] });
    const changed = await save({ ...server, id, expected_revision: 2, command: 'another-command' });
    expect(changed.servers[0]!.envKeys).toEqual([]);
    const http = await save({ id, expected_revision: 3, name: 'docs', harness_id: 'codex', enabled: true,
      type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'private-http-marker' } });
    expect(http.servers[0]!.headerKeys).toEqual(['Authorization']);
    expect(JSON.stringify(http)).not.toContain('private-http-marker');
    const cleared = await save({ id, expected_revision: 4, name: 'docs', harness_id: 'codex', enabled: true,
      type: 'http', url: 'https://example.com/mcp', headers: {} });
    expect(cleared.servers[0]!.headerKeys).toEqual([]);
    expect(await host.invoke('console', 'user_mcp_server_remove', { expected_revision: 5, id })).toEqual({ revision: 6, servers: [] });
    expect(await host.invoke('console', 'user_mcp_server_reset')).toEqual({ revision: 7, servers: [] });
  } finally { await host.dispose(); }
});
it('does not mutate server settings for malformed or unknown requests', async () => {
  const host = new PlaywrightTauriHost();
  try {
    await expect(host.invoke('console', 'user_mcp_server_upsert', { ...server, expected_revision: 0, unexpected: true })).rejects.toThrow();
    await expect(host.invoke('console', 'user_mcp_server_remove', { expected_revision: 0, id: 'missing' })).rejects.toMatchObject({ code: 'invalid_mcp_settings' });
    expect(await host.invoke('console', 'user_mcp_server_list')).toEqual({ revision: 0, servers: [] });
  } finally { await host.dispose(); }
});
