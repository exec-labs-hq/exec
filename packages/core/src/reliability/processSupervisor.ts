import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { platform } from 'node:os';
import { ReliabilityError, type TerminalState } from './errors.js';

const DEFAULT_OUTPUT_LIMIT = 1024 * 1024;
const DEFAULT_CANCEL_GRACE_MS = 2_000;
const DEFAULT_REAP_TIMEOUT_MS = 2_000;

export interface ProcessPolicy {
  inactivityTimeoutMs: number;
  hardTimeoutMs: number;
  cancelGraceMs?: number;
  reapTimeoutMs?: number;
  outputLimitBytes?: number;
}

export interface ProcessSpec {
  program: string;
  args?: readonly string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  policy: ProcessPolicy;
  signal?: AbortSignal;
  /** Optional lossless consumers. The owned pipe pauses until each write settles. */
  onStdout?: (chunk: Uint8Array) => Promise<void>;
  onStderr?: (chunk: Uint8Array) => Promise<void>;
  /** Shell execution is intentionally opt-in and only used by the bash tool. */
  shell?: boolean;
}

export interface ProcessResult {
  terminalState: TerminalState;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
  timedOutBy?: 'inactivity' | 'hard';
}

class TailBuffer {
  private chunks: Buffer[] = [];
  private length = 0;
  private dropped = false;

  constructor(private readonly limit: number) {}

  append(value: Buffer): void {
    if (this.limit === 0) {
      this.dropped ||= value.length > 0;
      return;
    }
    this.chunks.push(value);
    this.length += value.length;
    while (this.length > this.limit && this.chunks.length > 0) {
      const overflow = this.length - this.limit;
      const first = this.chunks[0]!;
      this.dropped = true;
      if (first.length <= overflow) {
        this.chunks.shift();
        this.length -= first.length;
      } else {
        this.chunks[0] = first.subarray(overflow);
        this.length -= overflow;
      }
    }
  }

  snapshot(): { text: string; truncated: boolean } {
    return { text: Buffer.concat(this.chunks, this.length).toString('utf8'), truncated: this.dropped };
  }
}

function positiveDuration(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new ReliabilityError({
      code: 'invalid_input',
      message: `The ${name} must be a positive duration.`,
      retryable: false,
    });
  }
  return Math.floor(value);
}

function outputLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_OUTPUT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 16 * 1024 * 1024) {
    throw new ReliabilityError({
      code: 'invalid_input',
      message: 'The process output limit is invalid.',
      retryable: false,
    });
  }
  return limit;
}

/** Send a signal to the complete process group created by runProcess. */
function signalTree(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  if (platform() === 'win32') {
    if (signal === 'SIGKILL') {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => child.kill('SIGKILL'));
      killer.unref();
    } else {
      child.kill(signal);
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

/**
 * Run one owned subprocess to exactly one terminal result.
 *
 * stdout/stderr are drained continuously and retained only as bounded tails.
 * Abort and timeout terminate the complete process group with TERM → KILL and
 * do not report completion until close/reap or a final bounded reap watchdog.
 */
export function runProcess(spec: ProcessSpec): Promise<ProcessResult> {
  const inactivityTimeoutMs = positiveDuration(spec.policy.inactivityTimeoutMs, 'inactivity timeout');
  const hardTimeoutMs = positiveDuration(spec.policy.hardTimeoutMs, 'hard timeout');
  const cancelGraceMs = positiveDuration(spec.policy.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS, 'cancellation grace');
  const reapTimeoutMs = positiveDuration(spec.policy.reapTimeoutMs ?? DEFAULT_REAP_TIMEOUT_MS, 'reap timeout');
  const limit = outputLimit(spec.policy.outputLimitBytes);

  if (spec.signal?.aborted) {
    return Promise.resolve({
      terminalState: 'cancelled', exitCode: null, signal: null,
      stdout: '', stderr: '', stdoutTruncated: false, stderrTruncated: false, durationMs: 0,
    });
  }

  return new Promise((resolve) => {
    const startedAt = Date.now();
    const stdout = new TailBuffer(limit);
    const stderr = new TailBuffer(limit);
    let terminalState: TerminalState | undefined;
    let timedOutBy: 'inactivity' | 'hard' | undefined;
    let settled = false;
    let finishing = false;
    let terminationStarted = false;
    let stdoutWrites = Promise.resolve();
    let stderrWrites = Promise.resolve();
    let graceTimer: NodeJS.Timeout | undefined;
    let reapTimer: NodeJS.Timeout | undefined;
    let inactivityTimer: NodeJS.Timeout;

    const options: SpawnOptionsWithoutStdio = {
      cwd: spec.cwd,
      env: spec.env,
      detached: platform() !== 'win32',
      shell: spec.shell ?? false,
      windowsHide: true,
    };
    const child = spawn(spec.program, [...(spec.args ?? [])], options);

    const clearTimers = (): void => {
      clearTimeout(inactivityTimer);
      clearTimeout(hardTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (reapTimer) clearTimeout(reapTimer);
      spec.signal?.removeEventListener('abort', onAbort);
    };

    const finish = (exitCode: number | null, exitSignal: NodeJS.Signals | null): void => {
      if (settled || finishing) return;
      finishing = true;
      clearTimers();
      void Promise.all([stdoutWrites, stderrWrites]).then(() => {
        settled = true;
        const out = stdout.snapshot();
        const err = stderr.snapshot();
        const state = terminalState ?? (exitCode === 0 ? 'succeeded' : 'failed');
        resolve({
          terminalState: state,
          exitCode,
          signal: exitSignal,
          stdout: out.text,
          stderr: err.text,
          stdoutTruncated: out.truncated,
          stderrTruncated: err.truncated,
          durationMs: Date.now() - startedAt,
          ...(timedOutBy ? { timedOutBy } : {}),
        });
      });
    };

    const terminate = (
      state: 'cancelled' | 'timed_out' | 'failed',
      timeoutKind?: 'inactivity' | 'hard',
    ): void => {
      if (terminationStarted || settled) return;
      terminationStarted = true;
      terminalState = state;
      timedOutBy = timeoutKind;
      signalTree(child, 'SIGTERM');
      graceTimer = setTimeout(() => {
        signalTree(child, 'SIGKILL');
        reapTimer = setTimeout(() => finish(null, 'SIGKILL'), reapTimeoutMs);
      }, cancelGraceMs);
    };

    const resetInactivity = (): void => {
      clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => terminate('timed_out', 'inactivity'), inactivityTimeoutMs);
    };
    const onAbort = (): void => terminate('cancelled');
    inactivityTimer = setTimeout(() => terminate('timed_out', 'inactivity'), inactivityTimeoutMs);
    const hardTimer = setTimeout(() => terminate('timed_out', 'hard'), hardTimeoutMs);
    spec.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      stdout.append(chunk);
      if (chunk.length > 0 && !terminationStarted) resetInactivity();
      if (spec.onStdout && chunk.length > 0) {
        child.stdout.pause();
        const owned = Buffer.from(chunk);
        stdoutWrites = stdoutWrites
          .then(() => spec.onStdout!(owned))
          .catch(() => terminate('failed'))
          .finally(() => child.stdout.resume());
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.append(chunk);
      if (chunk.length > 0 && !terminationStarted) resetInactivity();
      if (spec.onStderr && chunk.length > 0) {
        child.stderr.pause();
        const owned = Buffer.from(chunk);
        stderrWrites = stderrWrites
          .then(() => spec.onStderr!(owned))
          .catch(() => terminate('failed'))
          .finally(() => child.stderr.resume());
      }
    });
    child.on('error', () => {
      terminalState = 'failed';
      // A failed spawn has no process to reap and may not reliably emit close.
      if (child.pid === undefined) finish(null, null);
    });
    child.on('close', (code, exitSignal) => finish(code, exitSignal));
  });
}

export const nonInteractiveGitEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'Never',
  GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
};
