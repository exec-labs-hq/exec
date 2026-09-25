/**
 * The built-in browser as an MCP server, shaped once for every agent.
 *
 * The desktop app owns the browser webview, so it - and only it - hosts the
 * local, bearer-authed MCP endpoint that lets an agent drive that webview. The
 * app publishes the endpoint to this process through the environment; this
 * module turns that into the exact descriptor an ACP `newSession` expects.
 *
 * ```text
 *   app WKWebView ── hosts ──▶ 127.0.0.1 MCP endpoint (+bearer)
 *                                   │  EXEC_BROWSER_MCP_URL / _TOKEN (env)
 *                                   ▼
 *          browserMcpServers() ─▶ [{ type:'http', name:'exec-browser', ... }]
 *                                   │  injected identically into every ACP agent
 *                                   ▼
 *              Copilot / Grok / Kimi / ... newSession({ mcpServers })
 * ```
 *
 * Keeping this the single place that shapes the descriptor is what makes the
 * injection universal: no agent can drift from the others. When the endpoint is
 * absent the list is empty and the agent behaves exactly as before, so the
 * wiring is safe to land before the endpoint exists.
 */

import type * as acp from '@agentclientprotocol/sdk';

/** The stable name every agent sees for Exec's built-in browser MCP server. */
export const BROWSER_MCP_SERVER_NAME = 'exec-browser';

/** The environment keys the desktop app sets when the endpoint is live. */
export const BROWSER_MCP_URL_ENV = 'EXEC_BROWSER_MCP_URL';
export const BROWSER_MCP_TOKEN_ENV = 'EXEC_BROWSER_MCP_TOKEN';

/**
 * The local browser MCP endpoint the desktop app injected into this process.
 *
 * Both fields are required: a missing url or token means the endpoint is not
 * available, and no server is injected.
 */
export interface BrowserMcpEndpoint {
  readonly url?: string | undefined;
  readonly token?: string | undefined;
}

/** Read the browser MCP endpoint the desktop app injected into this process. */
export function browserMcpEndpointFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): BrowserMcpEndpoint {
  const url = env[BROWSER_MCP_URL_ENV]?.trim();
  const token = env[BROWSER_MCP_TOKEN_ENV]?.trim();
  if (!url || !token) return {};
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'http:'
      || parsed.hostname !== '127.0.0.1'
      || parsed.pathname !== '/mcp'
      || parsed.search !== ''
      || parsed.hash !== ''
      || parsed.username !== ''
      || parsed.password !== ''
    ) return {};
  } catch {
    return {};
  }
  return { url, token };
}

/**
 * The MCP servers to attach to an ACP session for built-in browser control.
 *
 * Returns a single HTTP MCP server pointing at the app's local, bearer-authed
 * endpoint, or an empty list when the endpoint is absent. The bearer travels as
 * an `Authorization` header so the token never lands in a config file on disk.
 */
export function browserMcpServers(
  endpoint: BrowserMcpEndpoint = browserMcpEndpointFromEnv(),
): acp.McpServer[] {
  const validated = validateEndpoint(endpoint);
  if (!validated) return [];
  return [
    {
      type: 'http',
      name: BROWSER_MCP_SERVER_NAME,
      url: validated.url,
      headers: [{ name: 'Authorization', value: `Bearer ${validated.token}` }],
    },
  ];
}

/**
 * The exact allowlisted environment a vendor child needs to reach the browser.
 *
 * Vendor launchers deliberately do not inherit the Harness Host environment.
 * Keeping this mapping here makes that security boundary explicit and prevents
 * an adapter from accidentally relying on broad environment inheritance.
 */
export function browserMcpChildEnvironment(
  endpoint: BrowserMcpEndpoint = browserMcpEndpointFromEnv(),
): Record<string, string> {
  const validated = validateEndpoint(endpoint);
  if (!validated) return {};
  return {
    [BROWSER_MCP_URL_ENV]: validated.url,
    [BROWSER_MCP_TOKEN_ENV]: validated.token,
  };
}

/**
 * Developer instructions that steer an agent to Exec's own browser tools.
 *
 * Attaching the `browser_*` tools is not enough: an agent that also sees a
 * global browser skill on disk (for example the `superset browser` skill) will
 * reach for that instead. t3code solves the same problem with a developer
 * instruction that names its product-native browser and forbids falling back to
 * global browser skills unless the native tools are truly absent. This mirrors
 * that, gated on the live endpoint so it is only asserted when the tools are
 * actually attached - the instruction never claims a tool the turn lacks.
 *
 * Returns an empty string when the endpoint is absent, so callers can append it
 * unconditionally.
 */
export function browserToolDeveloperInstructions(
  endpoint: BrowserMcpEndpoint = browserMcpEndpointFromEnv(),
): string {
  if (!validateEndpoint(endpoint)) return '';
  return [
    '## Exec built-in browser',
    '',
    `You are running inside Exec. The \`${BROWSER_MCP_SERVER_NAME}\` MCP server is Exec's own built-in browser, shown to the user on screen.`,
    'When the `browser_*` tools are available, prefer them for all web browsing: call `browser_open` to open or focus the built-in browser tab, `browser_navigate` to go to a URL, `browser_read` to read the current page title, URL, and visible text, `browser_snapshot` to inspect interactive elements with numbered references, `browser_click` to click elements, `browser_type` to enter text or submit forms, `browser_scroll` to scroll, and `browser_press_key` to press keyboard keys.',
    '',
    'Do not use any other browser, browser skill, or browser tool, even if one is installed or discoverable on this machine.',
    'That includes `exec-computer-use`, computer use, `terminal-browser`, any bundled third-party browser skill, a separate computer-use or automation browser, Chrome, curl, fetch, wget, a Node script, or standalone Playwright.',
    'Do not fall back to one merely because the built-in browser is initially closed or a first call fails.',
    'Use a different browser only when the `browser_*` tools are absent, the user explicitly asks for a specific other browser, or a `browser_*` call returns an explicit unsupported or unavailable error.',
    'Inspect a failed `browser_*` call and retry with corrected arguments when the error is actionable.',
  ].join('\n');
}

/**
 * Prepend browser steering developer instructions to the prompt on the first turn
 * of a session when browser MCP is active.
 *
 * If `alreadySteered` is true or the endpoint is absent, `userText` is returned unchanged.
 */
export function browserPromptPreamble(
  userText: string,
  endpoint: BrowserMcpEndpoint = browserMcpEndpointFromEnv(),
  alreadySteered: boolean = false,
): string {
  if (alreadySteered) return userText;
  const instructions = browserToolDeveloperInstructions(endpoint);
  if (!instructions) return userText;
  return userText ? `${instructions}\n\n${userText}` : instructions;
}

/** A Claude Agent SDK HTTP descriptor for the built-in browser. */
export function claudeBrowserMcpServers(
  endpoint: BrowserMcpEndpoint = browserMcpEndpointFromEnv(),
): Record<string, { type: 'http'; url: string; headers: Record<string, string> }> {
  const validated = validateEndpoint(endpoint);
  if (!validated) return {};
  return {
    [BROWSER_MCP_SERVER_NAME]: {
      type: 'http',
      url: validated.url,
      headers: { Authorization: `Bearer ${validated.token}` },
    },
  };
}

/** Codex app-server's native MCP configuration, passed as command-line overrides. */
export function codexBrowserMcpArgs(
  endpoint: BrowserMcpEndpoint = browserMcpEndpointFromEnv(),
): string[] {
  const validated = validateEndpoint(endpoint);
  if (!validated) return [];
  return [
    '--config',
    `mcp_servers.${BROWSER_MCP_SERVER_NAME}.url=${JSON.stringify(validated.url)}`,
    '--config',
    `mcp_servers.${BROWSER_MCP_SERVER_NAME}.bearer_token_env_var=${JSON.stringify(BROWSER_MCP_TOKEN_ENV)}`,
  ];
}

/**
 * OpenCode runtime configuration for the built-in browser.
 *
 * The token stays in the child environment. OpenCode expands the placeholder
 * while connecting, so the transient config string never contains a secret.
 */
export function openCodeBrowserMcpConfig(
  endpoint: BrowserMcpEndpoint = browserMcpEndpointFromEnv(),
  existing?: string | undefined,
): string | undefined {
  const validated = validateEndpoint(endpoint);
  if (!validated) return undefined;

  const base = parseOpenCodeConfig(existing);
  if (!base) return undefined;
  const existingMcp = record(base.mcp);
  const existingServers = record(existingMcp.servers);
  return JSON.stringify({
    ...base,
    mcp: {
      ...existingMcp,
      servers: {
        ...existingServers,
        [BROWSER_MCP_SERVER_NAME]: {
          type: 'remote',
          url: validated.url,
          oauth: false,
          codemode: false,
          headers: { Authorization: `Bearer {env:${BROWSER_MCP_TOKEN_ENV}}` },
        },
      },
    },
  });
}

function validateEndpoint(endpoint: BrowserMcpEndpoint): { url: string; token: string } | null {
  const { url, token } = endpoint;
  if (!url?.trim() || !token?.trim()) return null;
  const normalized = browserMcpEndpointFromEnv({
    [BROWSER_MCP_URL_ENV]: url,
    [BROWSER_MCP_TOKEN_ENV]: token,
  });
  return normalized.url && normalized.token
    ? { url: normalized.url, token: normalized.token }
    : null;
}

function parseOpenCodeConfig(existing: string | undefined): Record<string, unknown> | null {
  if (!existing?.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(existing);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value)
    ? value as Record<string, unknown>
    : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
