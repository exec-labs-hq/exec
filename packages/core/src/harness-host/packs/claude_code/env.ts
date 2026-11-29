import {
  execMcpChildEnvironment,
  type ExecMcpServer,
} from '../../mcp/execMcpServer.js';
import {
  allowlistedEnvironment,
  validateProxyBaseUrl,
} from '../../transport/childProcessChannel.js';

export const HARNESS_CLAUDE_API_KEY_ENV = 'EXEC_HARNESS_CLAUDE_API_KEY';
export const HARNESS_CLAUDE_BASE_URL_ENV = 'EXEC_HARNESS_CLAUDE_BASE_URL';

export function validateClaudeBaseUrl(value: string | undefined): string | undefined {
  return validateProxyBaseUrl(value);
}

/** The API key and scoped proxy URL reach only Claude Code's child, never a sibling harness. */
export function claudeSdkEnvironment(options: {
  readonly restricted: boolean;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly envSource?: Readonly<Record<string, string | undefined>>;
}): Record<string, string> {
  const environment: Record<string, string> = {
    ...allowlistedEnvironment(options.envSource),
    ...(options.restricted ? {} : execMcpChildEnvironment()),
  };
  if (options.apiKey) environment.ANTHROPIC_API_KEY = options.apiKey;
  const baseUrl = validateClaudeBaseUrl(options.baseUrl);
  if (baseUrl) environment.ANTHROPIC_BASE_URL = baseUrl;
  return environment;
}

export function claudeSessionEnv(params: {
  readonly base: Readonly<Record<string, string>>;
  readonly restricted: boolean;
  readonly canvas: boolean;
  readonly privateMcp: boolean;
  readonly execMcp: ExecMcpServer | null | undefined;
  readonly sessionEnvironment: Readonly<Record<string, string>> | undefined;
}): Record<string, string | undefined> {
  return {
    ...params.base,
    ...(params.restricted || params.canvas ? {} : execMcpChildEnvironment(params.execMcp)),
    ...params.sessionEnvironment,
    ...(params.canvas || params.privateMcp ? { EXEC_MCP_TOKEN: undefined } : {}),
  };
}

export function claudeChildSpawnEnvironment(params: {
  readonly base: Readonly<Record<string, string>>;
  readonly restricted: boolean;
  readonly canvas: boolean;
  readonly privateMcp: boolean;
  readonly execMcp: ExecMcpServer | null | undefined;
  readonly sessionEnvironment: Readonly<Record<string, string>> | undefined;
  readonly sdkSpawnEnv?: Readonly<Record<string, string | undefined>> | undefined;
}): Record<string, string> {
  const merged: Record<string, string> = {
    ...params.base,
    ...(params.restricted || params.canvas ? {} : execMcpChildEnvironment(params.execMcp)),
    ...params.sessionEnvironment,
  };
  if (params.sdkSpawnEnv) {
    for (const [key, value] of Object.entries(params.sdkSpawnEnv)) {
      if (value === undefined) continue;
      if (key === 'ANTHROPIC_BASE_URL' || key === 'ANTHROPIC_API_KEY') continue;
      merged[key] = value;
    }
  }
  if (params.canvas || params.privateMcp) delete merged.EXEC_MCP_TOKEN;
  return merged;
}
