/** Private, credential-free protocol between Core and the Exec Pi extension. */
export const PI_MCP_FRAME_BYTES = 1024 * 1024;
export const MAX_PI_MCP_FRAME_BYTES = PI_MCP_FRAME_BYTES;
export const PI_MCP_MAX_PENDING = 8;

export type PiMcpErrorCode =
  | 'unavailable'
  | 'not_ready'
  | 'tool_withdrawn'
  | 'concurrency_limit'
  | 'request_too_large'
  | 'response_too_large'
  | 'cancelled_before_dispatch'
  | 'cancelled_after_dispatch'
  | 'timeout_after_dispatch'
  | 'disconnected_after_dispatch';

export const PI_MCP_ERROR_MESSAGES: Readonly<Record<PiMcpErrorCode, string>> = {
  unavailable: 'Exec tools are unavailable.',
  not_ready: 'Pi has not attached the Exec tools.',
  tool_withdrawn: 'This Exec tool is no longer available.',
  concurrency_limit: 'Too many Exec tools are running (concurrency limit reached).',
  request_too_large: 'Exec tool request is too large (exceeds the size limit).',
  response_too_large: 'Exec tool response exceeds the size limit.',
  cancelled_before_dispatch: 'Exec tool call cancelled.',
  cancelled_after_dispatch: 'Exec tool call cancelled. Its action may have completed.',
  timeout_after_dispatch: 'Exec stopped waiting for the tool. Its action may have completed.',
  disconnected_after_dispatch:
    'Exec tools disconnected while waiting for the tool. Its action may have completed.',
};

export class PiMcpCallError extends Error {
  constructor(readonly code: PiMcpErrorCode) {
    super(PI_MCP_ERROR_MESSAGES[code]);
    this.name = 'PiMcpCallError';
  }
}

export function fitsPiMcpCallFrames(
  name: string,
  args: Record<string, unknown>,
  privateId = '9999999999999999',
): boolean {
  const privateBytes = Buffer.byteLength(
    `${JSON.stringify({ type: 'call', name, arguments: args, id: privateId })}\n`,
  );
  if (privateBytes > PI_MCP_FRAME_BYTES) return false;
  const mcpBytes = Buffer.byteLength(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: Number.MAX_SAFE_INTEGER,
      method: 'tools/call',
      params: { name, arguments: args },
    })}\n`,
  );
  return mcpBytes <= MAX_PI_MCP_FRAME_BYTES;
}

export interface PiMcpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface PiMcpCatalog {
  revision: number;
  worktreePath: string;
  scoped: boolean;
  resumeSessionFile: string | null;
  tools: PiMcpTool[];
  instructions: string;
}

export type PiMcpRequest =
  | { id: string; type: 'catalog' }
  | { id: string; type: 'call'; name: string; arguments: Record<string, unknown> }
  | { id: string; type: 'cancel'; targetId: string }
  | {
      id: string;
      type: 'ready';
      revision: number;
      sessionFile: string | null;
      toolNames: string[];
      error?: string;
    };

export interface PiMcpResponse {
  id: string;
  result?: unknown;
  error?: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPiMcpRequest(value: unknown): value is PiMcpRequest {
  if (!isRecord(value) || typeof value.id !== 'string' || !/^[0-9]{1,16}$/.test(value.id))
    return false;
  switch (value.type) {
    case 'catalog':
      return true;
    case 'call':
      return (
        typeof value.name === 'string' &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(value.name) &&
        isRecord(value.arguments)
      );
    case 'cancel':
      return typeof value.targetId === 'string' && /^[0-9]{1,16}$/.test(value.targetId);
    case 'ready':
      return (
        Number.isSafeInteger(value.revision) &&
        (value.revision as number) >= 0 &&
        (value.sessionFile === null || typeof value.sessionFile === 'string') &&
        Array.isArray(value.toolNames) &&
        value.toolNames.length <= 256 &&
        value.toolNames.every(
          (name) => typeof name === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(name),
        ) &&
        (value.error === undefined || typeof value.error === 'string')
      );
    default:
      return false;
  }
}

export function parsePiMcpCatalog(value: unknown): PiMcpCatalog {
  if (
    !isRecord(value) ||
    !Number.isSafeInteger(value.revision) ||
    (value.revision as number) < 0 ||
    typeof value.worktreePath !== 'string' ||
    typeof value.scoped !== 'boolean' ||
    !(value.resumeSessionFile === null || typeof value.resumeSessionFile === 'string') ||
    typeof value.instructions !== 'string' ||
    !Array.isArray(value.tools) ||
    value.tools.length > 256
  )
    throw new Error('Exec tool catalog is invalid.');
  const names = new Set<string>();
  for (const tool of value.tools) {
    if (
      !isRecord(tool) ||
      typeof tool.name !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(tool.name) ||
      names.has(tool.name) ||
      !(tool.description === undefined || typeof tool.description === 'string') ||
      !isRecord(tool.inputSchema)
    )
      throw new Error('Exec tool catalog contains an invalid tool.');
    names.add(tool.name);
  }
  return value as unknown as PiMcpCatalog;
}
