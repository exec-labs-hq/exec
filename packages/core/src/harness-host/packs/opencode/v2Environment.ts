import { AdapterError } from '../../adapter.js';

export const TOOL_FREE_AGENT = 'exec_tool_free_output';
const MAX_CONFIG_BYTES = 256 * 1024;
const DENY_PERMISSION = { action: '*', resource: '*', effect: 'deny' };
const DENY_TOOLS = { action: 'tool.use', resource: '*', effect: 'deny' };
const NATIVE_ENV = ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_MODELS_PATH',
  'OPENCODE_DISABLE_MODELS_FETCH', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'] as const;

function configObject(content: string | undefined): Record<string, unknown> {
  if (!content) return {};
  try {
    if (Buffer.byteLength(content) > MAX_CONFIG_BYTES) throw new Error();
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new AdapterError('invalid_request', 'OpenCode configuration could not be used for a tool-free request. Check its configuration and try again.');
  }
}

/** Forward OpenCode's native configuration and XDG roots to a V1 server child. */
export function openCodeV1Environment(
  source: Readonly<Record<string, string | undefined>> = process.env,
  canvasOnly = false,
): Record<string, string> {
  const inherited: Record<string, string> = {};
  for (const key of NATIVE_ENV) {
    if (source[key] !== undefined) inherited[key] = source[key];
  }
  if (!canvasOnly && source.OPENCODE_CONFIG_CONTENT) {
    inherited.OPENCODE_CONFIG_CONTENT = source.OPENCODE_CONFIG_CONTENT;
  }
  return inherited;
}

/** A private child override. Nothing is written to OpenCode's own configuration. */
export function openCodeV2Environment(
  source: Readonly<Record<string, string | undefined>> = process.env,
  toolFree = false,
): Record<string, string> {
  const inherited: Record<string, string> = {};
  for (const key of NATIVE_ENV) if (source[key] !== undefined) inherited[key] = source[key];
  const original = source.OPENCODE_CONFIG_CONTENT;
  if (!toolFree) return original ? { ...inherited, OPENCODE_CONFIG_CONTENT: original } : inherited;
  const config = configObject(original);
  const agents = config.agents && typeof config.agents === 'object' && !Array.isArray(config.agents)
    ? config.agents as Record<string, unknown> : {};
  return {
    ...inherited,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      ...config,
      default_agent: TOOL_FREE_AGENT,
      agents: {
        ...agents,
        [TOOL_FREE_AGENT]: {
          mode: 'primary', steps: 1, description: 'Answer a single request without using tools.',
          permissions: [DENY_PERMISSION],
        },
      },
      permissions: [...(Array.isArray(config.permissions) ? config.permissions : []), DENY_PERMISSION],
      policies: [...(Array.isArray(config.policies) ? config.policies : []), DENY_TOOLS],
    }),
    OPENCODE_CONFIG_PROJECT_DISABLE: '1',
    OPENCODE_DISABLE_CLAUDE_CODE: '1',
  };
}
