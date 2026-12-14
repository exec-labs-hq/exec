/**
 * User login-shell environment lookup for vendor CLIs launched from a macOS/Linux GUI process.
 *
 * `allowlistedEnvironment` intentionally keeps unrelated secrets out of global child environments.
 * Individual vendor dialects call {@link readUserShellEnvVar} for only their own documented keys.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

import { PROCESS_GROUP_GRACE_MS, terminateProcessGroup, type GroupTermination } from './terminateProcessGroup.js';

const ENV_MARKER_PREFIX = '__EXEC_SHELL_ENV_START__=';
/** Keep a successful login-shell snapshot warm across turns; explicit invalidation still forces a re-probe. */
const SHELL_CACHE_TTL_MS = 10 * 60_000;
/** Empty and failed probes use a shorter TTL so a transient shell failure retries sooner without hammering. */
const EMPTY_CACHE_TTL_MS = 30_000;
const PROBE_TIMEOUT_MS = 3_500;
const PROBE_MAX_BYTES = 1_048_576;
/** Fed to the login shell on stdin so no `shell -c` command string is ever built. */
const PROBE_SCRIPT = `printf '${ENV_MARKER_PREFIX}\\0'; env -0\nexit\n`;

interface LoginShellCache {
  readonly values: Readonly<Record<string, string>>;
  readonly expiresAtMs: number;
}
interface LoginShellProbe {
  readonly promise: Promise<void>;
  readonly cancel: () => void;
}

export interface PrepareLoginShellOptions {
  /** Explicit shell binary; also opts in to probing under the node test runner. */
  readonly shell?: string;
  readonly timeoutMs?: number;
  readonly now?: () => number;
}

let cachedLoginShellEnv: LoginShellCache | null = null;
let inFlightProbe: LoginShellProbe | null = null;
let cacheGeneration = 0;
/** Live detached probe groups, SIGKILLed synchronously if the process exits first. */
const liveGroups = new Set<{ readonly pid: number }>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on('exit', () => {
    for (const { pid } of liveGroups) {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  });
}

export function invalidateLoginShellEnvCache(): void {
  cacheGeneration += 1;
  cachedLoginShellEnv = null;
  inFlightProbe?.cancel();
  inFlightProbe = null;
}

function parseNullDelimitedEnv(raw: string): Record<string, string> {
  const fullMarker = `${ENV_MARKER_PREFIX}\0`;
  const markerIdx = raw.lastIndexOf(fullMarker);
  const body = markerIdx >= 0 ? raw.slice(markerIdx + fullMarker.length) : raw;
  const parsed: Record<string, string> = {};
  for (const entry of body.split('\0')) {
    const eq = entry.indexOf('=');
    if (eq > 0) {
      const key = entry.slice(0, eq).trim();
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        parsed[key] = entry.slice(eq + 1);
      }
    }
  }
  return parsed;
}

/** Spawns the login shell in its own process group; resolves null on any failure or timeout. */
function probeShellEnv(
  shell: string,
  timeoutMs: number,
): { readonly result: Promise<Record<string, string> | null>; readonly cancel: () => void } {
  let stop = (): void => undefined;
  const result = new Promise<Record<string, string> | null>((resolve) => {
    let settled = false;
    let output = '';
    let timer: NodeJS.Timeout | undefined;
    const finish = (value: Record<string, string> | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    try {
      const child = spawn(shell, ['-il'], {
        detached: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {
          HOME: process.env.HOME ?? homedir(),
          USER: process.env.USER ?? '',
          LOGNAME: process.env.LOGNAME ?? process.env.USER ?? '',
          SHELL: shell,
          TERM: 'dumb',
          PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
        },
      });
      const group = child.pid === undefined ? null : { pid: child.pid };
      if (group) {
        liveGroups.add(group);
        installExitHook();
      }
      let termination: GroupTermination | null = null;
      // TERM -> bounded grace -> KILL on the probe's own group; the promise settles at once.
      stop = () => {
        finish(null);
        termination ??= terminateProcessGroup(child.pid);
      };
      timer = setTimeout(stop, timeoutMs);
      child.on('error', () => finish(null));
      child.stdin.on('error', () => undefined);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        output += chunk;
        if (output.length > PROBE_MAX_BYTES) stop();
      });
      child.on('close', (code) => {
        // Reap anything the shell left behind (background jobs) in the same group.
        termination ??= terminateProcessGroup(child.pid);
        setTimeout(() => { if (group) liveGroups.delete(group); }, PROCESS_GROUP_GRACE_MS + 50).unref();
        const parsed = code === 0 ? parseNullDelimitedEnv(output) : {};
        finish(Object.keys(parsed).length > 0 ? parsed : null);
      });
      child.stdin.end(PROBE_SCRIPT);
    } catch {
      finish(null);
    }
  });
  return { result, cancel: () => stop() };
}

/**
 * Warms the login-shell environment off the hot path. Bounded, single-flight, and
 * never rejects. TTL starts when the probe completes; an invalidate during the
 * probe fences its result out.
 */
export function prepareLoginShellEnvironment(options: PrepareLoginShellOptions = {}): Promise<void> {
  const now = options.now ?? Date.now;
  if (cachedLoginShellEnv !== null && now() < cachedLoginShellEnv.expiresAtMs) {
    return Promise.resolve();
  }
  if (inFlightProbe !== null) return inFlightProbe.promise;
  if (process.platform === 'win32' || (process.env.NODE_TEST_CONTEXT && !options.shell)) {
    return Promise.resolve();
  }
  const shell = options.shell
    ?? process.env.SHELL
    ?? (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  const generation = cacheGeneration;
  const probe = probeShellEnv(shell, options.timeoutMs ?? PROBE_TIMEOUT_MS);
  const promise = probe.result.then((parsed) => {
    if (generation !== cacheGeneration) return;
    const previous = cachedLoginShellEnv?.values ?? {};
    const values = parsed ?? previous;
    const ttl = parsed ? SHELL_CACHE_TTL_MS : EMPTY_CACHE_TTL_MS;
    cachedLoginShellEnv = { values, expiresAtMs: now() + ttl };
    inFlightProbe = null;
  });
  inFlightProbe = { promise, cancel: probe.cancel };
  return promise;
}

/** Cache-only: never spawns. Call {@link prepareLoginShellEnvironment} at a Host boundary first. */
function loginShellValue(key: string): string | undefined {
  const value = cachedLoginShellEnv?.values[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function readUserShellEnvVar(
  key: string,
  sourceEnv?: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (sourceEnv) {
    const fromSource = sourceEnv[key];
    if (typeof fromSource === 'string' && fromSource.length > 0) return fromSource;
    // A caller-supplied environment is authoritative: never fall back to the process or login shell.
    if (sourceEnv !== process.env) return undefined;
  }
  const fromProc = process.env[key];
  if (typeof fromProc === 'string' && fromProc.length > 0) return fromProc;
  return loginShellValue(key);
}

export function augmentedCliPath(
  sourceEnv: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const isolated = sourceEnv !== process.env;
  const loginPath = isolated ? undefined : loginShellValue('PATH');
  const basePath = sourceEnv.PATH;
  if (process.platform === 'win32') return basePath;
  const home = sourceEnv.HOME ?? homedir();
  const priorityDirs = [
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
    // Check these on every lookup: an installer may create them after the shell probe was cached.
    join(home, '.grok', 'bin'),
    join(home, '.kimi-code', 'bin'),
    join(home, '.opencode', 'bin'),
    '/opt/homebrew/bin',
    ...(process.execPath ? [dirname(process.execPath)] : []),
  ];
  const fallbackDirs = ['/usr/local/bin'];
  const existing = [...(loginPath ?? '').split(delimiter), ...(basePath ?? '').split(delimiter)].filter(Boolean);
  const ordered: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (dir: string, mustExist: boolean): void => {
    if (!dir || seen.has(dir)) return;
    if (mustExist && !existsSync(dir)) return;
    seen.add(dir);
    ordered.push(dir);
  };
  for (const dir of priorityDirs) pushUnique(dir, true);
  for (const dir of existing) pushUnique(dir, false);
  for (const dir of fallbackDirs) pushUnique(dir, true);
  return ordered.length > 0 ? ordered.join(delimiter) : basePath;
}
