import { EXEC_MCP_SERVER_NAME } from '../mcp/execMcpServer.js';
import type { FetchFn, OpenCodeMcpConfig, OpenCodeMcpKind } from './opencode.js';

const MAX_RESPONSE_BYTES = 256 * 1024;
const ATTACH_TIMEOUT_MS = 10_000;
const SCOPED_NAME = /^exec-canvas-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
// The native settings and parseCustomMcpConfig already reserve Exec's own names.
const SAVED_NAME = /^(?!exec(?:$|_|-canvas-))[A-Za-z][A-Za-z0-9_-]{0,63}$/i;

const ALLOWED_NAME: Record<OpenCodeMcpKind, (name: string) => boolean> = {
  canvas: (name) => SCOPED_NAME.test(name),
  exec: (name) => name === EXEC_MCP_SERVER_NAME,
  saved: (name) => SAVED_NAME.test(name),
};

/**
 * One private authenticated server, one attachment, and fresh exact-name proof. The
 * configuration travels in this request, never in the child's environment, so no other
 * server's process can read it.
 */
export async function attachOpenCodeMcp(
  baseUrl: string,
  authorization: string,
  fetchFn: FetchFn,
  name: string,
  config: OpenCodeMcpConfig,
  kind: OpenCodeMcpKind,
): Promise<void> {
  if (!ALLOWED_NAME[kind](name)) throw refused();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ATTACH_TIMEOUT_MS);
  try {
    const request = async (method: 'GET' | 'POST') => {
      controller.signal.throwIfAborted();
      const response = await fetchFn(`${baseUrl}/mcp`, {
        method,
        headers: {
          Authorization: authorization,
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(method === 'POST' ? { body: JSON.stringify({ name, config }) } : {}),
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw refused();
      }
      return boundedObject(response, controller.signal);
    };
    // A Canvas descriptor must be new. Exec's own and saved servers replace a same-name one.
    if (kind === 'canvas' && Object.hasOwn(await request('GET'), name)) throw refused();
    await request('POST');
    const status = await request('GET');
    const target = status[name];
    if (!Object.hasOwn(status, name) || !object(target) ||
      Object.keys(target).length !== 1 || target.status !== 'connected') throw refused();
    controller.signal.throwIfAborted();
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function boundedObject(response: Response, signal: AbortSignal): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  const length = response.headers.get('content-length');
  if (length !== null && (!/^(0|[1-9][0-9]*)$/.test(length) ||
    !Number.isSafeInteger(Number(length)) || Number(length) > MAX_RESPONSE_BYTES)) {
    await response.body?.cancel().catch(() => undefined);
    throw refused();
  }
  if (!response.body) throw refused();
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const result = await reader.read();
      signal.throwIfAborted();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (!result.value.byteLength || bytes > MAX_RESPONSE_BYTES) throw refused();
      chunks.push(result.value);
    }
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!object(value)) throw refused();
    return value;
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function refused(): Error {
  // The client maps every failure to one safe OpenCodeTransportError.
  return new Error('OpenCode tool connection was not established.');
}
