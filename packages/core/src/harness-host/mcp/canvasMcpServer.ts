import { isAbsolute } from 'node:path';
import { AdapterError } from '../adapter.js';
import { execMcpFromEnv, type ExecMcpServer, type ExecMcpServerOptions } from './execMcpServer.js';

const NATIVE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Environment = Readonly<Record<string, string | undefined>>;

/** Only a native-owned session and its explicit grant can construct this descriptor. */
export function canvasMcpServer(
  sessionId: string,
  options: ExecMcpServerOptions & { token: string },
  env: Environment = process.env,
): ExecMcpServer {
  if (typeof options.token !== 'string' || options.token.length < 1 || options.token.length > 256 ||
      !/^[A-Za-z0-9_-]+$/.test(options.token) || typeof sessionId !== 'string' || !NATIVE_UUID.test(sessionId) ||
      !identity(options.projectId) || !identity(options.harnessId) ||
      (options.workspacePath !== undefined && !workspace(options.workspacePath))) {
    throw new AdapterError('invalid_request', 'Canvas tool access is invalid.');
  }
  const server = execMcpFromEnv(env, options);
  // The existing helper deliberately omits malformed tokens for ordinary chat.
  // Canvas must fail before startup rather than continue with an absent grant.
  if (!server) throw new AdapterError('unsupported_capability', 'Canvas tools are unavailable. Restart Exec and try again.');
  if (!server.token || server.token !== options.token ||
      !identity(server.projectId) || !identity(server.harnessId) ||
      (server.workspacePath !== undefined && !workspace(server.workspacePath))) {
    throw new AdapterError('invalid_request', 'Canvas tool access is invalid.');
  }
  return { ...server, name: `exec-canvas-${sessionId}`, canvasOnly: true };
}

function identity(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 512 &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f]/.test(value));
}

function workspace(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 4096 && isAbsolute(value) &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f]/.test(value);
}
