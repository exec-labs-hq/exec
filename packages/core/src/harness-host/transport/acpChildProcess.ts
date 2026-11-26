/** A supervised stdio child for the official ACP SDK's NDJSON stream. */

import { spawn, type ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';

import type * as acp from '@agentclientprotocol/sdk';

import { loadAcpSdk } from './acpSdk.js';

import { processDiagnostics, StderrTail } from '../../diagnostics/recorder.js';
import type { LogFields } from '../../logging/index.js';
import { AcpTransportError } from './acpErrors.js';
import { ChildExitOwner } from './childExitOwner.js';
import { allowlistedEnvironment, channelLog, type ChannelLogSink, type SpawnFn } from './childProcessChannel.js';
export interface AcpChildProcessOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly scrubEnvKeys?: readonly string[];
  readonly logTag: string;
  /** Called once after physical exit, or a spawn failure that created no process. */
  readonly onExit?: () => void;
  readonly spawnFn?: SpawnFn;
  readonly log?: (message: string) => void;
  /** Canvas only: close resolves only after the actual child exit is observed. */
  readonly exitRequired?: true;
}

/** A supervised stdio child suitable for the official ACP SDK's NDJSON stream. */
export class AcpChildProcess {
  private readonly child: ChildProcess;
  private readonly logSink: ChannelLogSink;
  private terminated = false;
  private readonly closedPromise: Promise<void>;
  private resolveClosed!: () => void;
  private outputPauseCount = 0;
  private readonly stderrTail: StderrTail;
  private readonly diagnostics = processDiagnostics();
  private readonly exitOwner: ChildExitOwner | undefined;
  private memoizedStream: acp.Stream | undefined;
  private innerStreamPromise: Promise<acp.Stream> | undefined;

  constructor(options: AcpChildProcessOptions) {
    this.logSink = options.log ? (message) => options.log!(message) : channelLog(options.logTag);
    this.stderrTail = new StderrTail(options.cwd);
    const spawnFn = options.spawnFn ?? spawn;
    const childEnv: Record<string, string> = { ...allowlistedEnvironment(), ...(options.env ?? {}) };
    for (const key of options.scrubEnvKeys ?? []) {
      delete childEnv[key];
    }
    this.child = spawnFn(options.command, options.args, {
      cwd: options.cwd,
      env: childEnv,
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
        const lines = text.split(/\r?\n/);
        for (const line of lines) this.stderrTail.push(line);
        this.log('child process wrote stderr', {
          lines: lines.length,
          bytes: Buffer.byteLength(chunk),
          code: 'child_stderr',
        });
      }
    });
    let exitNotified = false;
    const notifyExit = () => {
      if (exitNotified) return;
      exitNotified = true;
      try { options.onExit?.(); } catch { this.log('could not remove temporary agent configuration'); }
    };
    this.child.on('error', (error) => {
      if (typeof this.child.pid !== 'number') notifyExit();
      this.finish('child process failed to start', { code: 'spawn_failed', error });
    });
    this.child.on('exit', (code, signal) => {
      notifyExit();
      this.diagnostics?.childExited({
        childName: options.logTag,
        exitCode: code,
        signal,
        stderrTail: this.stderrTail.snapshot(),
      });
      this.finish('child process exited', { exit_code: code ?? 0, ...(signal ? { signal } : {}) });
    });
  }

  openStream(): Promise<acp.Stream> {
    const { stdin, stdout } = this.child;
    if (!stdin || !stdout) {
      return Promise.reject(new AcpTransportError('The coding agent did not provide a protocol connection.'));
    }
    this.innerStreamPromise ??= loadAcpSdk()
      .then((sdk) =>
        sdk.ndJsonStream(
          Writable.toWeb(stdin) as WritableStream<Uint8Array>,
          Readable.toWeb(stdout) as ReadableStream<Uint8Array>,
        ),
      )
      .catch((error: unknown) => {
        this.innerStreamPromise = undefined;
        throw error;
      });
    return this.innerStreamPromise;
  }

  get stream(): acp.Stream {
    if (!this.child.stdin || !this.child.stdout) {
      throw new AcpTransportError('The coding agent did not provide a protocol connection.');
    }
    if (this.memoizedStream) return this.memoizedStream;
    let reader: ReadableStreamDefaultReader<acp.AnyMessage> | undefined;
    let writer: WritableStreamDefaultWriter<acp.AnyMessage> | undefined;
    let cancelled = false;
    const getReader = async () => (reader ??= (await this.openStream()).readable.getReader());
    const getWriter = async () => (writer ??= (await this.openStream()).writable.getWriter());
    this.memoizedStream = {
      readable: new ReadableStream<acp.AnyMessage>(
        {
          async pull(controller) {
            const result = await (await getReader()).read();
            if (cancelled) return;
            if (result.done) controller.close();
            else controller.enqueue(result.value);
          },
          async cancel(reason) {
            cancelled = true;
            await reader?.cancel(reason).catch(() => undefined);
          },
        },
        { highWaterMark: 0 },
      ),
      writable: new WritableStream<acp.AnyMessage>({
        async write(chunk) {
          const active = await getWriter();
          await active.ready;
          await active.write(chunk);
        },
        async close() {
          await writer?.close().catch(() => undefined);
        },
        async abort(reason) {
          await writer?.abort(reason).catch(() => undefined);
        },
      }),
    };
    return this.memoizedStream;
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

  async close(graceMs = 300): Promise<void> {
    if (this.exitOwner) return this.exitOwner.close(graceMs);
    if (this.terminated) return;
    this.child.stdin?.end();
    if (await this.waitForExit(Math.min(graceMs, 250))) return;
    this.child.kill('SIGTERM');
    if (await this.waitForExit(500)) return;
    this.log('did not exit within the grace period; terminating');
    this.child.kill('SIGKILL');
    await this.waitForExit(300);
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

  private finish(reason: string, fields?: LogFields): void {
    if (this.terminated) return;
    this.terminated = true;
    this.log(reason, fields);
    this.resolveClosed();
  }

  private log(message: string, fields?: LogFields): void {
    this.logSink(message, fields);
  }
}
