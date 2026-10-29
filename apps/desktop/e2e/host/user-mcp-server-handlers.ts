import { USER_MCP_AGENTS, type UserMcpServer, type UserMcpServersSnapshot } from '../../ui/platform/tauri/user-mcp-servers.js';
import { array, boolean, count, dictionary, id, object, oneOf, text } from '../contracts/schema.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

const emptyRequest = object({});
const removeRequest = object({ expected_revision: count, id });
const upsertRequest = object({ expected_revision: count, name: id, harness_id: id,
  enabled: boolean, type: oneOf('stdio', 'http') }, {
  id, command: text, args: array(text), url: text, env: dictionary(text), headers: dictionary(text),
});

/** Native refusals carry this code, which the settings UI maps to its own copy. */
const invalid = (message: string): Error => Object.assign(new Error(message), {
  code: 'invalid_mcp_settings', retryable: false,
});

/** Settings fake retains public metadata only. It never starts servers or stores credentials. */
export function registerUserMcpServerHandlers(host: PlaywrightTauriHost): void {
  const servers = new Map<string, UserMcpServer>();
  let revision = 0;
  let nextId = 0;
  const snapshot = (): UserMcpServersSnapshot => structuredClone({ revision, servers: [...servers.values()] });
  const requireRevision = (expected: unknown): void => {
    if (expected !== revision) throw Object.assign(new Error('These settings changed. Refresh and try again.'), {
      code: 'user_mcp_conflict', retryable: true,
    });
  };
  host.registerHandler('user_mcp_server_list', (args) => {
    emptyRequest(args, 'user_mcp_server_list');
    return snapshot();
  });
  host.registerHandler('user_mcp_server_upsert', (args) => {
    upsertRequest(args, 'user_mcp_server_upsert');
    requireRevision(args.expected_revision);
    const prior = args.id === undefined ? undefined : servers.get(String(args.id));
    if (args.id !== undefined && !prior) throw invalid('Server not found.');
    const name = String(args.name);
    const harnessId = String(args.harness_id);
    const type = args.type as UserMcpServer['type'];
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) || /^(exec$|exec_|exec-canvas-)/i.test(name)
      || !USER_MCP_AGENTS.some((agent) => agent.value === harnessId)
      || (!prior && servers.size >= 16)
      || [...servers.values()].some((row) => row.id !== prior?.id && row.harnessId === harnessId
        && row.name.toLowerCase() === name.toLowerCase())) {
      throw invalid('Check the server name and supported agent.');
    }
    const command = args.command as string | undefined;
    const commandArgs = (args.args ?? []) as string[];
    const url = args.url as string | undefined;
    if (type === 'stdio' ? !command?.trim() || url !== undefined
      : !url?.trim() || command !== undefined || commandArgs.length !== 0
        || !USER_MCP_AGENTS.some((agent) => agent.value === harnessId && agent.http)) {
      throw invalid('Check the server connection details.');
    }
    if (type === 'http' && harnessId === 'terminal:curated:copilot' && new URL(url!).href.includes('?')) {
      throw invalid('Use request headers for sign-in details.');
    }
    const sameDestination = prior?.harnessId === harnessId && prior.type === type && prior.command === command
      && prior.url === url && JSON.stringify(prior.args ?? []) === JSON.stringify(commandArgs);
    const keys = (field: 'env' | 'headers', previous: string[]): string[] => args[field] === undefined
      ? sameDestination ? [...previous] : [] : Object.keys(args[field] as Record<string, string>).sort();
    const record: UserMcpServer = {
      id: prior?.id ?? `user-mcp-server-${++nextId}`, name, harnessId, enabled: args.enabled === true, type,
      ...(command === undefined ? {} : { command }), args: [...commandArgs], ...(url === undefined ? {} : { url }),
      envKeys: keys('env', prior?.envKeys ?? []), headerKeys: keys('headers', prior?.headerKeys ?? []),
    };
    if ((type === 'stdio' && record.headerKeys.length !== 0) || (type === 'http' && record.envKeys.length !== 0)) {
      throw invalid('Use environment variables for commands and headers for URLs.');
    }
    servers.set(record.id, record);
    revision += 1;
    return snapshot();
  });
  // The fake never holds damaged data, so it models only a reset that succeeds. Native refusal
  // of a readable registry is covered by the Rust tests.
  host.registerHandler('user_mcp_server_reset', (args) => {
    emptyRequest(args, 'user_mcp_server_reset');
    servers.clear();
    revision += 1;
    return snapshot();
  });
  host.registerHandler('user_mcp_server_remove', (args) => {
    removeRequest(args, 'user_mcp_server_remove');
    requireRevision(args.expected_revision);
    if (!servers.delete(String(args.id))) throw invalid('Server not found.');
    revision += 1;
    return snapshot();
  });
}
