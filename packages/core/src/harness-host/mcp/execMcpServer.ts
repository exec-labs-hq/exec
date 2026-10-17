/**
 * Exec's MCP server, shaped once for every agent.
 *
 * ```text
 *   execd ── EXEC_MCP_COMMAND, EXEC_MCP_SOCKET (env) ──▶ harness host
 *                                                          │ one descriptor, each vendor's shape
 *                                                          ▼
 *   agent ── stdio ──▶ exec-mcp ── mcp.sock ──▶ execd MCP hub ──▶ tools (the built-in browser today)
 * ```
 *
 * Ordinary chat attaches the shared `exec` server. Canvas sessions instead
 * carry an exact scoped name, --canvas-only argv and a short-lived capability.
 * Vendor adapters deliver that credential through their private control channel
 * or child environment; it must not enter argv, logs or persisted configuration.
 * This module shapes descriptors. Each adapter owns connection readiness and
 * credential isolation for its vendor.
 */

import { isAbsolute } from 'node:path';
import { AdapterError } from '../adapter.js';
import { canvasToolDeveloperInstructions } from './canvasInstructions.js';

import type * as acp from '@agentclientprotocol/sdk';

/** The server name every agent sees. */
export const EXEC_MCP_SERVER_NAME = 'exec';
/** The stub's absolute path, provided by execd. */
export const EXEC_MCP_COMMAND_ENV = 'EXEC_MCP_COMMAND';
/** The hub's socket, provided by execd; the stub falls back to Exec's data directory. */
export const EXEC_MCP_SOCKET_ENV = 'EXEC_MCP_SOCKET';
export const EXEC_HARNESS_ID_ENV = 'EXEC_HARNESS_ID';
/** One conversation's capability. It lives only in that session's process environment. */
export const EXEC_MCP_TOKEN_ENV = 'EXEC_MCP_TOKEN';
const MAX_TOKEN_LENGTH = 256;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;

const MAX_PATH_LENGTH = 4096;

export interface ExecMcpServerOptions {
  readonly projectId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly harnessId?: string | undefined;
  readonly token?: string | undefined;
}

/** How to launch Exec's MCP server. */
export interface ExecMcpServer {
  readonly name?: string;
  readonly canvasOnly?: true;
  readonly command: string;
  readonly socket?: string | undefined;
  readonly projectId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly harnessId?: string | undefined;
  readonly token?: string | undefined;
}

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Every helper below takes `server`. `undefined` means "use the server execd
 * gave this process"; `null` means "attach none". A caller that must not offer
 * tools (the private lesson writer) passes `null`, because an explicit
 * `undefined` falls through to the environment default.
 */

/** The server execd provided to this process, or `undefined` when it provided none. */
export function execMcpFromEnv(
  env: Environment = process.env,
  options?: ExecMcpServerOptions | string,
): ExecMcpServer | undefined {
  const command = validPath(env[EXEC_MCP_COMMAND_ENV]);
  if (!command) return undefined;
  const socket = validPath(env[EXEC_MCP_SOCKET_ENV]);
  let pid: string | undefined;
  let wsPath: string | undefined;
  let harnessId: string | undefined;
  let token: string | undefined;
  if (typeof options === 'string') {
    if (isAbsolute(options)) {
      wsPath = options;
    } else {
      pid = options;
    }
  } else if (options) {
    pid = options.projectId;
    wsPath = options.workspacePath;
    harnessId = options.harnessId;
    token = validToken(options.token);
  }
  pid = pid ?? env['EXEC_PROJECT_ID'] ?? env['EXEC_MCP_PROJECT_ID'];
  wsPath = wsPath ?? env['EXEC_WORKSPACE_PATH'] ?? env['EXEC_MCP_WORKSPACE_PATH'];
  harnessId = harnessId ?? env[EXEC_HARNESS_ID_ENV];
  return {
    command,
    ...(socket ? { socket } : {}),
    ...(pid ? { projectId: pid } : {}),
    ...(wsPath ? { workspacePath: wsPath } : {}),
    ...(harnessId?.trim() ? { harnessId } : {}),
    ...(token ? { token } : {}),
  };
}

/** ACP `newSession` / `resumeSession` servers. Stdio is the transport every ACP agent must support. */
export function acpMcpServers(server: ExecMcpServer | null | undefined = execMcpFromEnv()): acp.McpServerStdio[] {
  if (!server) return [];
  return [{
    name: server.name ?? EXEC_MCP_SERVER_NAME,
    command: server.command,
    args: server.canvasOnly ? ['--canvas-only'] : [],
    env: Object.entries(socketEnvironment(server)).map(([name, value]) => ({ name, value })),
  }];
}

/** Claude Agent SDK `mcpServers`. */
export function claudeMcpServers(
  server: ExecMcpServer | null | undefined = execMcpFromEnv(),
): Record<string, { type: 'stdio'; command: string; args: string[]; env: Record<string, string> }> {
  if (!server) return {};
  return {
    [server.name ?? EXEC_MCP_SERVER_NAME]: { type: 'stdio', command: server.command,
      args: server.canvasOnly ? ['--canvas-only'] : [], env: socketEnvironment(server) },
  };
}

/**
 * Codex app-server overrides. Codex gives MCP servers a filtered environment,
 * so the socket travels by name through `env_vars`, from the child environment.
 * Exec owns these tools and enforces its own guards, and it cannot answer
 * Codex's approval elicitation, so the server's tools are pre-approved.
 */
export function codexMcpArgs(server: ExecMcpServer | null | undefined = execMcpFromEnv()): string[] {
  if (!server) return [];
  const key = `mcp_servers.${server.name ?? EXEC_MCP_SERVER_NAME}`;
  return [
    '--config', `${key}.command=${JSON.stringify(server.command)}`,
    '--config', `${key}.args=${JSON.stringify(server.canvasOnly ? ['--canvas-only'] : [])}`,
    '--config', `${key}.env_vars=${JSON.stringify(Object.keys(socketEnvironment(server)))}`,
    '--config', `${key}.default_tools_approval_mode="approve"`,
    ...(server.canvasOnly ? ['--config', `${key}.required=true`] : []),
  ];
}

/**
 * OpenCode runtime configuration (`OPENCODE_CONFIG_CONTENT`), merged into any
 * existing content. `undefined` when there is no server or the existing
 * content cannot be merged safely.
 */
export function openCodeMcpConfig(
  server: ExecMcpServer | null | undefined = execMcpFromEnv(),
  existing?: string | undefined,
): string | undefined {
  if (!server) return undefined;
  const base = parseObject(existing);
  if (!base) {
    if (server.canvasOnly) throw new AdapterError('invalid_request', 'Canvas tool configuration is invalid.');
    return undefined;
  }
  const existingMcp = record(base.mcp);
  const existingServers = record(existingMcp.servers);
  const name = server.name ?? EXEC_MCP_SERVER_NAME;
  if (server.canvasOnly && ((base.mcp !== undefined && !isRecord(base.mcp)) ||
      (existingMcp.servers !== undefined && !isRecord(existingMcp.servers)) ||
      Object.hasOwn(existingServers, name))) {
    throw new AdapterError('invalid_request', 'Canvas tool configuration is invalid.');
  }
  return JSON.stringify({
    ...base,
    mcp: {
      ...existingMcp,
      servers: {
        ...existingServers,
        [name]: {
          type: 'local',
          command: [server.command, ...(server.canvasOnly ? ['--canvas-only'] : [])],
          ...(server.canvasOnly ? { codemode: false } : {}),
          environment: socketEnvironment(server),
        },
      },
    },
  });
}

/**
 * The allowlisted variables a vendor child needs so the stub it launches finds
 * the hub. Vendor launchers do not inherit the harness host's environment;
 * this makes that boundary explicit.
 */
export function execMcpChildEnvironment(
  server: ExecMcpServer | null | undefined = execMcpFromEnv(),
): Record<string, string> {
  return server ? socketEnvironment(server) : {};
}

/**
 * Developer instructions that steer an agent to Exec's own browser tools.
 * Attaching the tools is not enough: an agent that also sees a global browser
 * skill will reach for it. Asserted only when the server is attached, so the
 * instruction never claims a tool the turn lacks.
 */
export function browserToolDeveloperInstructions(server: ExecMcpServer | null | undefined = execMcpFromEnv()): string {
  if (!server) return '';
  if (server.canvasOnly) return canvasToolDeveloperInstructions(server);
  return [
    '## Exec built-in browser',
    '',
    `You are running inside Exec. The \`${EXEC_MCP_SERVER_NAME}\` MCP server provides Exec's own built-in browser, shown to the user on screen.`,
    'When the `browser_*` tools are available, prefer them for all web browsing. `browser_open` opens a web address in a new tab that belongs to this chat and returns its tab number; pass that number as `tab` to `browser_navigate`, `browser_read` (title, URL, and visible text), `browser_snapshot` (interactive elements with numbered references), `browser_click`, `browser_type`, `browser_scroll`, and `browser_press_key`.',
    'Open one tab per page to work on several pages in parallel; `browser_tabs` lists this chat\'s tabs, and `browser_close` closes one you no longer need.',
    'If `browser_open` reports that capacity is reached, call `browser_tabs`, close an unneeded tab you own with `browser_close`, then open only the needed tab. Do not repeatedly retry until capacity changes.',
    '',
    'Do not use any other browser, browser skill, or browser tool, even if one is installed or discoverable on this machine.',
    'That includes `exec-computer-use`, computer use, `terminal-browser`, any bundled third-party browser skill, a separate computer-use or automation browser, Chrome, curl, fetch, wget, a Node script, or standalone Playwright.',
    'Do not fall back to one merely because the built-in browser is initially closed or a first call fails.',
    'Use a different browser only when the `browser_*` tools are absent, the user explicitly asks for a specific other browser, or a `browser_*` call returns an explicit unsupported or unavailable error.',
    'Inspect a failed `browser_*` call and retry with corrected arguments when the error is actionable.',
  ].join('\n');
}

/** Prepend the browser steering to a session's first prompt, once. */
export function browserPromptPreamble(
  userText: string,
  server: ExecMcpServer | null | undefined = execMcpFromEnv(),
  alreadySteered: boolean = false,
): string {
  if (alreadySteered) return userText;
  const instructions = browserToolDeveloperInstructions(server);
  if (!instructions) return userText;
  return userText ? `${instructions}\n\n${userText}` : instructions;
}

function socketEnvironment(server: ExecMcpServer): Record<string, string> {
  const env: Record<string, string> = {};
  if (server.socket) {
    env[EXEC_MCP_SOCKET_ENV] = server.socket;
  }
  if (server.projectId) {
    env['EXEC_PROJECT_ID'] = server.projectId;
    env['EXEC_MCP_PROJECT_ID'] = server.projectId;
  }
  if (server.workspacePath) {
    env['EXEC_WORKSPACE_PATH'] = server.workspacePath;
    env['EXEC_MCP_WORKSPACE_PATH'] = server.workspacePath;
  }
  if (server.harnessId) {
    env[EXEC_HARNESS_ID_ENV] = server.harnessId;
  }
  if (server.token) {
    env[EXEC_MCP_TOKEN_ENV] = server.token;
  }
  return env;
}

/** A token is base64url from execd. Anything else is dropped, never passed on. */
function validToken(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 && value.length <= MAX_TOKEN_LENGTH && TOKEN_PATTERN.test(value)
    ? value
    : undefined;
}

function validPath(value: string | undefined): string | undefined {
  const path = value?.trim();
  if (!path || path.length > MAX_PATH_LENGTH || !isAbsolute(path)) return undefined;
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f]/.test(path) ? undefined : path;
}

function parseObject(existing: string | undefined): Record<string, unknown> | null {
  if (!existing?.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(existing);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
