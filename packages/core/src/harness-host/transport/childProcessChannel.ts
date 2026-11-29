/**
 * A {@link JsonRpcChannel} backed by a child process's stdio.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 *
 * This is the only file in the Harness Host that starts a process, so it is the
 * only place the process-ownership rules need stating:
 *
 * - **No `detached`.** Rust owns the process group; a detached child would
 *   survive app exit and keep working against the user's worktree.
 * - **stdout is protocol, stderr is diagnostics.** Vendor chatter on stderr is
 *   forwarded to the log, never parsed.
 * - **`cwd` is mandatory.** A coding agent with an inherited working directory is
 *   a coding agent operating outside the worktree the host validated.
 * - **The environment is an explicit allowlist.** Inheriting the desktop's whole
 *   environment would hand every vendor CLI whatever secrets happen to be in it.
 */

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';

import { processDiagnostics, StderrTail } from '../../diagnostics/recorder.js';
import { ChildExitOwner } from './childExitOwner.js';
import { readLfDelimited } from './lfLineReader.js';
import { augmentedCliPath } from './loginShellEnv.js';
import type { JsonRpcChannel } from './jsonRpc.js';
import { processLogger, type LogFields } from '../../logging/index.js';
import { classifiedChannelFields } from './channelLogFields.js';

/** The default sink for a channel's diagnostics when its owner supplies none. */
export type ChannelLogSink = (message: string, fields?: LogFields) => void;
export const channelLog = (component: string): ChannelLogSink => {
  const logger = processLogger().child({ component });
  return (message, fields) => logger.info(message, classifiedChannelFields(fields));
};

/** Injected in tests so no test spawns a real process. */
export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface ChildProcessChannelOptions {
  readonly command: string;
  readonly args?: readonly string[];
  /** The validated worktree. The agent may not run anywhere else. */
  readonly cwd: string;
  /**
   * Extra environment for this child only.
   *
   * Merged over an allowlisted base (`PATH`, `HOME`, `SHELL`, `LANG`, `TERM`,
   * `TMPDIR`, and the platform's user identity), never over `process.env`.
   */
  readonly env?: Readonly<Record<string, string>>;
  /** Prefix for diagnostics, for example `codex`. */
  readonly logTag: string;
  readonly spawnFn?: SpawnFn;
  readonly log?: (message: string) => void;
  /** Canvas only: close resolves only after the actual child exit is observed. */
  readonly exitRequired?: true;
  /** A configured provider may echo credentials in stderr; retain only fixed diagnostics. */
  readonly privateDiagnostics?: true;
}

/** Environment variables a vendor CLI legitimately needs (explicit allowlist, never provider secrets). */
const INHERITED_ENV_KEYS = [
  'PATH',
  'HOME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TERM',
  'TMPDIR',
  'USER',
  'LOGNAME',
  'SystemRoot',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  // Non-secret vendor data-root overrides; provider credentials stay excluded.
  'CODEX_HOME',
  'COPILOT_HOME',
  'KIMI_CODE_HOME',
  'GROK_HOME',
  'PI_CODING_AGENT_DIR',
  'XDG_CONFIG_HOME',
] as const;

export const HARNESS_OPENAI_API_KEY_ENV = 'EXEC_HARNESS_OPENAI_API_KEY';
export const HARNESS_OPENAI_BASE_URL_ENV = 'EXEC_HARNESS_OPENAI_BASE_URL';
export function hasControlCharacters(value: string, rejectSpace = false): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (rejectSpace && (code === 0x20 || /\s/u.test(value[i]!)))) {
      return true;
    }
  }
  return false;
}

export function validateProxyBaseUrl(value: string | undefined): string | undefined {
  if (!value || value.length > 4_096 || hasControlCharacters(value, true) || !URL.canParse(value)) {
    return undefined;
  }
  const parsed = new URL(value);
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.hostname === '') {
    return undefined;
  }
  return parsed.username === '' && parsed.password === '' && parsed.hash === '' ? value : undefined;
}

export function allowlistedEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const key of INHERITED_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) environment[key] = value;
  }
  if (source === process.env && !process.env.NODE_TEST_CONTEXT) {
    const cliPath = augmentedCliPath(source);
    if (cliPath) environment.PATH = cliPath;
  }
  return environment;
}

export function childProcessEnvironment(
  logTag: string,
  extraEnv?: Readonly<Record<string, string>>,
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const environment = allowlistedEnvironment(source);
  if (logTag === 'codex' || logTag === 'pi') {
    const apiKey = source[HARNESS_OPENAI_API_KEY_ENV];
    if (apiKey && apiKey.length <= 16 * 1024 && !hasControlCharacters(apiKey)) {
      environment.OPENAI_API_KEY = apiKey;
    }
    const baseUrl = validateProxyBaseUrl(source[HARNESS_OPENAI_BASE_URL_ENV]);
    if (baseUrl) environment.OPENAI_BASE_URL = baseUrl;
  }
  return extraEnv ? { ...environment, ...extraEnv } : environment;
}

export class ChildProcessChannel implements JsonRpcChannel {
  private readonly child: ChildProcess;
  private lineHandler: ((line: string) => void | Promise<void>) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;
  private exited = false;
  private readonly logTag: string;
  private readonly privateDiagnostics: boolean;
  private readonly logSink: ChannelLogSink;
  private readonly stderrTail: StderrTail;
  private readonly diagnostics = processDiagnostics();
  private readonly exitOwner: ChildExitOwner | undefined;

  constructor(options: ChildProcessChannelOptions) {
    this.logTag = options.logTag;
    this.privateDiagnostics = options.privateDiagnostics === true;
    this.logSink = options.log ? (message) => options.log!(message) : channelLog(options.logTag);
    this.stderrTail = new StderrTail(options.cwd);

    const spawnFn = options.spawnFn ?? spawn;
    this.child = spawnFn(options.command, options.args ?? [], {
      cwd: options.cwd,
      env: childProcessEnvironment(options.logTag, options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: false,
    });
    if (typeof this.child.pid === 'number' && this.child.pid > 0) {
      this.diagnostics?.childStarted(this.logTag, this.child.pid);
    }
    if (options.exitRequired) this.exitOwner = new ChildExitOwner(this.child);

    if (this.child.stdout) {
      // Strict LF-delimited JSONL avoids readline splitting on U+2028 / U+2029.
      readLfDelimited(
        this.child.stdout,
        (line) => this.lineHandler?.(line),
        () => this.failEventIngestion(),
      );
    }
    if (this.child.stderr) {
      // stderr is diagnostics only, using the same bounded LF splitter.
      readLfDelimited(
        this.child.stderr,
        (line) => {
          const diagnostic = options.privateDiagnostics ? 'Connected tools wrote diagnostic output.' : line;
          this.stderrTail.push(diagnostic);
          this.log('child process wrote stderr', {
            lines: 1,
            bytes: Buffer.byteLength(line),
            code: 'child_stderr',
          });
        },
        () => this.failEventIngestion(),
      );
    }

    this.child.on('error', (error) => {
      // A spawn failure (missing binary) arrives here, not as a throw.
      this.finish(`could not start ${options.command}: ${error.message}`);
    });
    this.child.on('exit', (code, signal) => {
      this.diagnostics?.childExited({
        childName: this.logTag,
        exitCode: code,
        signal,
        stderrTail: this.stderrTail.snapshot(),
      });
      this.finish(
        signal
          ? `the agent process stopped (${signal})`
          : `the agent process exited (code ${code ?? 0})`,
      );
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  write(line: string): void {
    if (this.exited) throw new Error('the agent process has exited');
    const stdin = this.child.stdin;
    if (!stdin || stdin.destroyed) throw new Error('the agent process is not accepting input');
    stdin.write(line);
  }

  onLine(handler: (line: string) => void | Promise<void>): void {
    this.lineHandler = handler;
  }

  onExit(handler: (reason: string) => void): void {
    this.exitHandler = handler;
    // A process that died before the handler was attached must still be reported.
    if (this.exited) handler('the agent process has exited');
  }

  log(message: string, fields?: LogFields): void {
    const diagnostic = this.privateDiagnostics ? 'Connected tools wrote diagnostic output.' : message;
    this.logSink(diagnostic, this.privateDiagnostics ? undefined : fields);
  }

  /** Close stdin cleanly, then SIGKILL after the bounded grace period. */
  async close(graceMs = 2_000): Promise<void> {
    if (this.exitOwner) return this.exitOwner.close(graceMs);
    if (this.exited) return;
    this.child.stdin?.end();
    const exited = await this.waitForExit(graceMs);
    if (!exited) {
      this.log('did not exit within the grace period; terminating');
      this.child.kill('SIGKILL');
      await this.waitForExit(500);
    }
  }

  private waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.exited) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this.exited), timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      this.child.once('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  private finish(reason: string): void {
    if (this.exited) return;
    this.exited = true;
    this.exitHandler?.(reason);
  }

  /** Stop the session immediately when a durable event cannot be accepted. */
  private failEventIngestion(): void {
    if (this.exited) return;
    this.log('native event handler failed; stopping the agent session');
    this.finish('Exec could not save the agent response');
    this.child.stdin?.end();
    this.child.kill('SIGTERM');
  }
}
