/** A supervised stdio child for the official ACP SDK's NDJSON stream. */

import { spawn, type ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';

import * as acp from '@agentclientprotocol/sdk';

import { processDiagnostics, redactDiagnosticText, StderrTail } from '../../diagnostics/recorder.js';
import { AcpTransportError } from './acpErrors.js';
import { ChildExitOwner } from './childExitOwner.js';
import { allowlistedEnvironment, type SpawnFn } from './childProcessChannel.js';

export interface AcpChildProcessOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly logTag: string;
  readonly spawnFn?: SpawnFn;
  readonly log?: (message: string) => void;
  /** Canvas only: close resolves only after the actual child exit is observed. */
  readonly exitRequired?: true;
}

/** A supervised stdio child suitable for the official ACP SDK's NDJSON stream. */
export class AcpChildProcess {
  private readonly child: ChildProcess;
  private readonly logSink: (message: string) => void;
  private terminated = false;
  private readonly closedPromise: Promise<void>;
  private resolveClosed!: () => void;
  private outputPauseCount = 0;
  private readonly stderrTail: StderrTail;
  private readonly diagnostics = processDiagnostics();
  private readonly exitOwner: ChildExitOwner | undefined;

  constructor(options: AcpChildProcessOptions) {
    this.logSink = options.log ?? ((message) => process.stderr.write(`${message}\n`));
    this.stderrTail = new StderrTail(options.cwd);
    const spawnFn = options.spawnFn ?? spawn;
    this.child = spawnFn(options.command, options.args, {
      cwd: options.cwd,
      env: { ...allowlistedEnvironment(), ...(options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: false,
    });
    if (typeof this.child.pid === 'number' && this.child.pid > 0) {
      this.diagnostics?.childStarted(options.logTag, this.child.pid);
    }
    if (options.exitRequired) this.exitOwner = new ChildExitOwner(this.child);
    this.closedPromise = new Promise((resolve) => {
      this.resolveClosed = resolve;
    });

    this.child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = String(chunk).trim();
      if (text !== '') {
        for (const line of text.split(/\r?\n/)) this.stderrTail.push(line);
        this.log(`stderr: ${redactDiagnosticText(text, options.cwd)}`);
      }
    });
    this.child.on('error', (error) => this.finish(`could not start ${options.command}: ${error.message}`));
    this.child.on('exit', (code, signal) => {
      this.diagnostics?.childExited({
        childName: options.logTag,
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

  get stream(): acp.Stream {
    if (!this.child.stdin || !this.child.stdout) {
      throw new AcpTransportError('The coding agent did not provide a protocol connection.');
    }
    return acp.ndJsonStream(
      Writable.toWeb(this.child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>,
    );
  }

  get closed(): Promise<void> {
    return this.closedPromise;
  }

  /** Reference-counted because the ACP SDK may dispatch buffered notifications concurrently. */
  pauseOutput(): void {
    this.outputPauseCount += 1;
    this.child.stdout?.pause();
  }

  resumeOutput(): void {
    if (this.outputPauseCount === 0) return;
    this.outputPauseCount -= 1;
    if (this.outputPauseCount === 0 && !this.terminated) this.child.stdout?.resume();
  }

  async close(graceMs = 2_000): Promise<void> {
    if (this.exitOwner) return this.exitOwner.close(graceMs);
    if (this.terminated) return;
    this.child.stdin?.end();
    const exited = await this.waitForExit(graceMs);
    if (!exited) {
      this.log('did not exit within the grace period; terminating');
      this.child.kill('SIGKILL');
      await this.waitForExit(500);
    }
  }

  private waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.terminated) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this.terminated), timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      this.child.once('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  private finish(reason: string): void {
    if (this.terminated) return;
    this.terminated = true;
    this.log(reason);
    this.resolveClosed();
  }

  private log(message: string): void {
    this.logSink(`[acp] ${message}`);
  }
}
