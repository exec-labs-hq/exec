/** Private, per-conversation server configuration supplied by native admission. */
import { isIP } from 'node:net';
import { basename } from 'node:path';
import { AdapterError, type CreateSessionRequest } from '../adapter.js';

export type CustomMcpServer =
  | { name: string; type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { name: string; type: 'http'; url: string; headers: Record<string, string> };

const SUPPORTED = new Set([
  'claude_code',
  'codex',
  'opencode',
  'kimi_code',
  'copilot',
  'grok_build',
  'antigravity_cli',
  'cursor',
  'muse_code',
  'hermes',
  'omp',
]);
const HTTP_SUPPORTED = new Set(['claude_code', 'codex', 'opencode']);
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const CONTROL = /\p{Cc}/u;
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash']);

/** Error messages are fixed: the input may contain credentials. */
export function parseCustomMcpConfig(value: unknown): CustomMcpServer[] {
  if (value === undefined) return [];
  if (typeof value !== 'string' || Buffer.byteLength(value) > 65_536) throw invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw invalid(); }
  if (!Array.isArray(parsed) || parsed.length > 16) throw invalid();
  const names = new Set<string>();
  return parsed.map((server: unknown): CustomMcpServer => {
    if (!record(server) || typeof server.name !== 'string' || !NAME.test(server.name) ||
      /^exec(?:$|_|-canvas-)/i.test(server.name) || names.has(server.name.toLowerCase())) throw invalid();
    names.add(server.name.toLowerCase());
    if (server.type === 'stdio') {
      exactKeys(server, ['name', 'type', 'command', 'args', 'env']);
      if (!text(server.command) || !Array.isArray(server.args) || server.args.length > 128 ||
        !server.args.every((arg: unknown) => text(arg, true)) ||
        shellCommand(server.command, server.args)) throw invalid();
      return { name: server.name, type: 'stdio', command: server.command,
        args: [...server.args] as string[], env: stringMap(server.env, 'env') };
    }
    if (server.type === 'http') {
      exactKeys(server, ['name', 'type', 'url', 'headers']);
      if (!text(server.url)) throw invalid();
      let url: URL;
      try { url = new URL(server.url); } catch { throw invalid(); }
      if (url.username || url.password || server.url.includes('#') || (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && (['localhost', '[::1]'].includes(url.hostname) ||
          (isIP(url.hostname) === 4 && url.hostname.startsWith('127.')))))) throw invalid();
      return { name: server.name, type: 'http', url: server.url,
        headers: stringMap(server.headers, 'headers') };
    }
    throw invalid();
  });
}

/** No settings discovery here: restricted/native admissions never inherit servers. */
export function customMcpForSession(
  request: Pick<CreateSessionRequest, 'customMcpConfig' | 'sessionMode' | 'filePolicy' | 'mcpToken'>,
  harnessId: string,
): CustomMcpServer[] {
  const servers = parseCustomMcpConfig(request.customMcpConfig);
  if (!servers.length) return servers;
  if (request.sessionMode !== undefined || request.filePolicy === 'read_only') {
    throw new AdapterError('invalid_request', 'Connected tools are unavailable in this restricted conversation.');
  }
  if (!SUPPORTED.has(harnessId) ||
    (!HTTP_SUPPORTED.has(harnessId) && servers.some((server) => server.type === 'http'))) {
    throw new AdapterError('unsupported_capability', 'This coding agent does not support these connected tools.');
  }
  return servers;
}

/**
 * A shell given an inline script, such as `bash -c ...`. This catches only that obvious shape
 * to prevent mistakes. A wrapper program can still start a shell, so it is not a security
 * boundary: the saved command always runs with the agent's own authority. Keep in step with
 * `inline_shell_script` in the native validator.
 */
export function shellCommand(command: string, args: string[]): boolean {
  const lowered = args.map((arg) => arg.toLowerCase());
  const executable = basename(command).toLowerCase().replace(/\.exe$/, '');
  if (executable === 'cmd') return lowered.includes('/c');
  if (executable === 'powershell' || executable === 'pwsh') {
    return lowered.some((arg) => ['-c', '-command', '-encodedcommand'].includes(arg));
  }
  if (!POSIX_SHELLS.has(executable)) return false;
  // Options end at `--` or the first operand: later arguments belong to the script.
  // `-o`/`+o` consume the next argument as their value.
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === '--' || !(arg.startsWith('-') || arg.startsWith('+'))) return false;
    if (arg.startsWith('-') && /^-[A-Za-z]+$/.test(arg) && lowered[index]?.includes('c')) return true;
    if (['-o', '+o', '-O', '+O'].includes(arg)) index += 1;
  }
  return false;
}

function stringMap(value: unknown, kind: 'env' | 'headers'): Record<string, string> {
  if (!record(value) || Object.keys(value).length > 64) throw invalid();
  const entries = Object.entries(value);
  const names = new Set<string>();
  for (const [name, item] of entries) {
    const key = kind === 'headers' ? name.toLowerCase() : name;
    if (!text(name) || Buffer.byteLength(name) > 128 || !text(item, true) || names.has(key) ||
      !(kind === 'env' ? /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) : /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) ||
      (kind === 'env' && /^EXEC_/i.test(name))) throw invalid();
    names.add(key);
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function text(value: unknown, empty = false): value is string {
  return typeof value === 'string' && (empty || value.trim().length > 0) &&
    Buffer.byteLength(value) <= 4096 && !CONTROL.test(value);
}

function exactKeys(value: Record<string, unknown>, expected: string[]): void {
  if (Object.keys(value).length !== expected.length || expected.some((key) => !Object.hasOwn(value, key))) throw invalid();
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(): AdapterError {
  return new AdapterError('invalid_request', 'The connected tools configuration is invalid.');
}
