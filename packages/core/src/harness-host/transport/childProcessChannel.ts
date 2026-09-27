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
import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';

import { processDiagnostics, redactDiagnosticText, StderrTail } from '../../diagnostics/recorder.js';
import type { JsonRpcChannel } from './jsonRpc.js';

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
}

/**
 * Environment variables a vendor CLI legitimately needs to function.
 *
 * An allowlist rather than a denylist: a denylist silently leaks every variable
 * nobody thought of, and provider tokens live in exactly those.
 */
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
  // These are non-secret vendor data-root overrides.  Without forwarding them,
  // detection could inspect one configuration root while the child agent uses
  // another.  Provider credentials themselves remain deliberately excluded.
  'CODEX_HOME',
  'COPILOT_HOME',
  'KIMI_CODE_HOME',
  'XDG_CONFIG_HOME',
] as const;

/** A JSONL peer that withholds LF must not make the host retain unlimited data. */
const MAX_UNTERMINATED_LF_RECORD_BYTES = 1_048_576;

export function allowlistedEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const key of INHERITED_ENV_KEYS) {
    const value = source[key];
    if (value !== undefined) environment[key] = value;
  }
  return environment;
}

export class ChildProcessChannel implements JsonRpcChannel {
  private readonly child: ChildProcess;
  private lineHandler: ((line: string) => void | Promise<void>) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;
  private exited = false;
  private readonly logTag: string;
  private readonly logSink: (message: string) => void;
  private readonly stderrTail: StderrTail;
  private readonly diagnostics = processDiagnostics();

  constructor(options: ChildProcessChannelOptions) {
    this.logTag = options.logTag;
    this.logSink = options.log ?? ((message) => process.stderr.write(`${message}\n`));
    this.stderrTail = new StderrTail(options.cwd);

    const spawnFn = options.spawnFn ?? spawn;
    this.child = spawnFn(options.command, options.args ?? [], {
      cwd: options.cwd,
      env: { ...allowlistedEnvironment(), ...(options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      // Never detached: the Rust process group must be able to reach this child
      // and everything it starts.
      detached: false,
    });
    if (typeof this.child.pid === 'number' && this.child.pid > 0) {
      this.diagnostics?.childStarted(this.logTag, this.child.pid);
    }

    if (this.child.stdout) {
      // Pi RPC's protocol is strict JSONL: only LF terminates a record. Node's
      // `readline` also splits on U+2028 and U+2029, both of which are valid in
      // a JSON string, so it would corrupt a valid Pi message. Codex benefits
      // from the same exact framing without changing its wire semantics.
      readLfDelimited(
        this.child.stdout,
        (line) => this.lineHandler?.(line),
        () => this.failEventIngestion(),
      );
    }
    if (this.child.stderr) {
      // stderr is diagnostics, not protocol, but keeping the same splitter
      // avoids a second subtly different stream implementation.
      readLfDelimited(
        this.child.stderr,
        (line) => {
          this.stderrTail.push(line);
          this.log(`stderr: ${redactDiagnosticText(line, options.cwd)}`);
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

  log(message: string): void {
    this.logSink(`[${this.logTag}] ${message}`);
  }

  /**
   * Ask the process to stop, then make sure.
   *
   * Closing stdin is how a well-behaved JSON-RPC agent learns to shut down.
   * `SIGKILL` after the grace period is the backstop; the Rust process group is
   * the backstop for *that*.
   */
  async close(graceMs = 2_000): Promise<void> {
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

  /**
   * A rejected line handler means Exec could not durably accept a native event.
   * Continuing could consume a later completion event and falsely report
   * success, so this session is stopped at the source. Internal error detail is
   * deliberately excluded from both diagnostics and the session close reason.
   */
  private failEventIngestion(): void {
    if (this.exited) return;
    this.log('native event handler failed; stopping the agent session');
    this.finish('Exec could not save the agent response');
    this.child.stdin?.end();
    this.child.kill('SIGTERM');
  }
}

/**
 * Split UTF-8 stream data on LF only, accepting CRLF by removing one trailing
 * CR. `StringDecoder` keeps multi-byte characters intact across chunk edges.
 */
function readLfDelimited(
  stream: Readable,
  onLine: (line: string) => void | Promise<void>,
  onError: (error: unknown) => void = () => undefined,
): void {
  const decoder = new StringDecoder('utf8');
  let buffered = '';
  let chain = Promise.resolve();
  let failed = false;

  const fail = (error: unknown): void => {
    if (failed) return;
    failed = true;
    onError(error);
  };

  const drain = async (chunk: string): Promise<void> => {
    buffered += chunk;
    let delimiter = buffered.indexOf('\n');
    while (delimiter !== -1) {
      const record = buffered.slice(0, delimiter);
      buffered = buffered.slice(delimiter + 1);
      if (Buffer.byteLength(record, 'utf8') > MAX_UNTERMINATED_LF_RECORD_BYTES) {
        throw new Error('native protocol record exceeded its maximum size');
      }
      await onLine(record.endsWith('\r') ? record.slice(0, -1) : record);
      delimiter = buffered.indexOf('\n');
    }
    if (Buffer.byteLength(buffered, 'utf8') > MAX_UNTERMINATED_LF_RECORD_BYTES) {
      throw new Error('native protocol record exceeded its maximum size');
    }
  };

  stream.on('data', (chunk: Buffer | string) => {
    if (failed) return;
    stream.pause();
    chain = chain
      .then(() => drain(decoder.write(chunk)))
      .then(() => {
        if (!failed) stream.resume();
      })
      .catch(fail);
  });
  stream.on('end', () => {
    if (failed) return;
    chain = chain
      .then(async () => {
        const tail = `${decoder.end()}${buffered}`;
        // A well-formed JSONL peer always sends LF. Reporting a final diagnostic
        // fragment is still better than silently throwing it away when a process
        // exits immediately after writing it.
        if (tail !== '') await onLine(tail.endsWith('\r') ? tail.slice(0, -1) : tail);
      })
      .catch(fail);
  });
}
