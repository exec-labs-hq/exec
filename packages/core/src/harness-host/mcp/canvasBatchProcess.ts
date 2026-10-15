/**
 * One Canvas batch child with physical exit ownership (contract 12.7).
 *
 * `runBatchProcess` may report a result after a bounded reap watchdog even when
 * the child is still alive. A Canvas turn must not: its run settles only after
 * the captured child's actual exit. If the child survives SIGTERM and SIGKILL,
 * `done` rejects with `ChildExitError` and the caller keeps `owner` so a later
 * close retries the same child. Output is a bounded tail; there is no shell and
 * no detached process group.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import type { ProcessPolicy, ProcessResult } from '../../reliability/processSupervisor.js';
import type { TerminalState } from '../../reliability/errors.js';
import { ChildExitOwner } from '../transport/childExitOwner.js';
import { allowlistedEnvironment, type SpawnFn } from '../transport/childProcessChannel.js';

const DRAIN_MS = 250;
const DEFAULT_GRACE_MS = 2_000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface CanvasBatchRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** The descriptor environment, the only place the capability travels. */
  readonly env: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly policy: ProcessPolicy;
  readonly spawnFn?: SpawnFn;
  readonly onStdout?: (chunk: Uint8Array) => Promise<void>;
  readonly onStderr?: (chunk: Uint8Array) => Promise<void>;
}

export interface CanvasBatchRun {
  readonly owner: ChildExitOwner;
  readonly done: Promise<ProcessResult>;
}

class Tail {
  private data = Buffer.alloc(0);
  truncated = false;
  constructor(private readonly limit: number) {}
  append(chunk: Buffer): void {
    this.data = Buffer.concat([this.data, chunk]);
    if (this.data.length > this.limit) {
      this.data = this.data.subarray(this.data.length - this.limit);
      this.truncated = true;
    }
  }
  text(): string { return this.data.toString('utf8'); }
}

export function startCanvasBatch(request: CanvasBatchRequest): CanvasBatchRun {
  const { policy } = request;
  const limit = Math.min(policy.outputLimitBytes ?? MAX_OUTPUT_BYTES, MAX_OUTPUT_BYTES);
  const graceMs = policy.cancelGraceMs ?? DEFAULT_GRACE_MS;
  const startedAt = Date.now();
  const child: ChildProcess = (request.spawnFn ?? spawn)(request.command, request.args, {
    cwd: request.cwd,
    env: { ...allowlistedEnvironment(), ...request.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: false,
    shell: false,
  });
  const owner = new ChildExitOwner(child);
  const stdout = new Tail(limit);
  const stderr = new Tail(limit);
  let state: TerminalState | undefined;
  let timedOutBy: 'inactivity' | 'hard' | undefined;
  let terminating: Promise<void> | undefined;
  let writes: Promise<void> = Promise.resolve();
  let inactivity: NodeJS.Timeout;
  let settle: (result: ProcessResult) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;

  const done = new Promise<ProcessResult>((resolve, reject) => { settle = resolve; fail = reject; });
  const clear = (): void => {
    clearTimeout(inactivity);
    clearTimeout(hard);
    request.signal.removeEventListener('abort', onAbort);
  };
  const terminate = (next: TerminalState, kind?: 'inactivity' | 'hard'): void => {
    if (terminating || owner.exited) return;
    state = next;
    timedOutBy = kind;
    try { child.kill('SIGTERM'); } catch { /* exit observation decides */ }
    terminating = owner.close(graceMs).catch((error: unknown) => { clear(); fail(error); });
  };
  const bump = (): void => {
    clearTimeout(inactivity);
    inactivity = setTimeout(() => terminate('timed_out', 'inactivity'), policy.inactivityTimeoutMs);
  };
  const onAbort = (): void => terminate('cancelled');
  const hard = setTimeout(() => terminate('timed_out', 'hard'), policy.hardTimeoutMs);
  bump();
  if (request.signal.aborted) onAbort();
  else request.signal.addEventListener('abort', onAbort, { once: true });

  const pipe = (
    stream: ChildProcess['stdout'], tail: Tail, sink: CanvasBatchRequest['onStdout'],
  ): void => {
    stream?.on('data', (chunk: Buffer) => {
      tail.append(chunk);
      if (chunk.length > 0 && !terminating) bump();
      if (!sink || chunk.length === 0) return;
      stream.pause();
      const owned = Buffer.from(chunk);
      writes = writes.then(() => sink(owned)).catch(() => terminate('failed'))
        .finally(() => stream.resume());
    });
  };
  pipe(child.stdout, stdout, request.onStdout);
  pipe(child.stderr, stderr, request.onStderr);

  let finished = false;
  const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (finished) return;
    finished = true;
    clear();
    void writes.then(() => settle({
      terminalState: state ?? (code === 0 ? 'succeeded' : 'failed'),
      exitCode: code, signal, stdout: stdout.text(), stderr: stderr.text(),
      stdoutTruncated: stdout.truncated, stderrTruncated: stderr.truncated,
      durationMs: Date.now() - startedAt, ...(timedOutBy ? { timedOutBy } : {}),
    }));
  };
  child.once('exit', (code, signal) => {
    // Streams drain after exit; a descendant holding a pipe must not hold the result.
    const timer = setTimeout(() => finish(code, signal), DRAIN_MS);
    child.once('close', () => { clearTimeout(timer); finish(code, signal); });
  });
  child.on('error', () => {
    state = 'failed';
    if (child.pid === undefined) finish(null, null);
  });
  return { owner, done };
}
