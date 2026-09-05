/**
 * Supervised Agent Client Protocol connection for Harness Host packs.
 *
 * This file deliberately owns only ACP transport concerns: process lifecycle,
 * protocol-version negotiation, request correlation, and agent-to-client
 * callbacks.  Kimi Code and Copilot map their own vendor semantics in their
 * individual packs; ACP is not a lowest-common-denominator harness adapter.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';

import * as acp from '@agentclientprotocol/sdk';

import { processDiagnostics, redactDiagnosticText, StderrTail } from '../../diagnostics/recorder.js';
import { allowlistedEnvironment, type SpawnFn } from './childProcessChannel.js';

/** Mirrors the Rust bridge request deadline so a silent ACP peer cannot wedge
 * the TypeScript host after Rust has given the renderer a recoverable error. */
export const DEFAULT_ACP_REQUEST_TIMEOUT_MS = 60_000;

export interface AcpChildProcessOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly logTag: string;
  readonly spawnFn?: SpawnFn;
  readonly log?: (message: string) => void;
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

export interface AcpClientOptions {
  readonly stream: acp.Stream;
  readonly onSessionUpdate: (update: acp.SessionNotification) => void | Promise<void>;
  readonly onPermissionRequest: (
    request: acp.RequestPermissionRequest,
  ) => Promise<acp.RequestPermissionResponse>;
  readonly onClosed?: () => void;
  readonly requestTimeoutMs?: number;
  readonly outputFlowControl?: Pick<AcpChildProcess, 'pauseOutput' | 'resumeOutput'>;
}

interface PromptLiveness {
  renew(): void;
  suspend(): () => void;
}

/** A connected ACP client with only the stable v1 methods Harness Host needs. */
export class AcpClient {
  private readonly connection: acp.ClientConnection;
  private initialized = false;
  private readonly promptActivity = new Map<string, PromptLiveness>();
  private sessionUpdateTail: Promise<void> = Promise.resolve();
  private sessionUpdateFailure: unknown;

  private constructor(
    connection: acp.ClientConnection,
    private readonly requestTimeoutMs: number,
  ) {
    this.connection = connection;
  }

  static async connect(options: AcpClientOptions): Promise<AcpClient> {
    const clientRef: { current?: AcpClient } = {};
    const app = acp
      .client({ name: 'Exec Harness Host' })
      .onNotification(acp.methods.client.session.update, ({ params }) =>
        clientRef.current?.enqueueSessionUpdate(params, options) ?? options.onSessionUpdate(params))
      .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
        clientRef.current?.notePromptActivity(params.sessionId);
        const resumePromptDeadline = clientRef.current?.suspendPromptDeadline(params.sessionId);
        try {
          return await options.onPermissionRequest(params);
        } finally {
          resumePromptDeadline?.();
        }
      });
    const connection = app.connect(options.stream);
    connection.closed.then(() => options.onClosed?.()).catch(() => options.onClosed?.());
    const client = new AcpClient(connection, options.requestTimeoutMs ?? DEFAULT_ACP_REQUEST_TIMEOUT_MS);
    clientRef.current = client;
    await client.initialize();
    return client;
  }

  async newSession(request: acp.NewSessionRequest): Promise<acp.NewSessionResponse> {
    return withTimeout(this.connection.agent.request(acp.methods.agent.session.new, request), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }

  async loadSession(request: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse> {
    return withTimeout(this.connection.agent.request(acp.methods.agent.session.load, request), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }

  async resumeSession(request: acp.ResumeSessionRequest): Promise<acp.ResumeSessionResponse> {
    return withTimeout(this.connection.agent.request(acp.methods.agent.session.resume, request), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }

  async prompt(request: acp.PromptRequest): Promise<acp.PromptResponse> {
    const result = await this.waitForPromptActivity(
      request.sessionId,
      this.connection.agent.request(acp.methods.agent.session.prompt, request),
    );
    await this.sessionUpdateTail;
    if (this.sessionUpdateFailure !== undefined) {
      const failure = this.sessionUpdateFailure;
      this.sessionUpdateFailure = undefined;
      throw failure;
    }
    return result;
  }

  async setConfigOption(request: acp.SetSessionConfigOptionRequest): Promise<acp.SetSessionConfigOptionResponse> {
    return withTimeout(this.connection.agent.request(acp.methods.agent.session.setConfigOption, request), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }

  async closeSession(sessionId: string): Promise<void> {
    await withTimeout(this.connection.agent.request(acp.methods.agent.session.close, { sessionId }), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }

  async cancel(sessionId: string): Promise<void> {
    await this.connection.agent.notify(acp.methods.agent.session.cancel, { sessionId });
  }

  close(error?: unknown): void {
    this.connection.close(error);
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return;
    const result = await withTimeout(this.connection.agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'Exec', version: '0.0.1' },
    }), this.requestTimeoutMs, 'The coding agent did not respond in time.');
    if (result.protocolVersion !== acp.PROTOCOL_VERSION) {
      this.connection.close();
      throw new AcpTransportError('This coding agent uses an incompatible Agent Client Protocol version.');
    }
    this.initialized = true;
  }

  private notePromptActivity(sessionId: string): void {
    this.promptActivity.get(sessionId)?.renew();
  }

  private enqueueSessionUpdate(
    update: acp.SessionNotification,
    options: AcpClientOptions,
  ): Promise<void> {
    options.outputFlowControl?.pauseOutput();
    const pending = this.sessionUpdateTail.then(async () => {
      this.notePromptActivity(update.sessionId);
      await options.onSessionUpdate(update);
    });
    this.sessionUpdateTail = pending.catch((error: unknown) => {
      this.sessionUpdateFailure ??= error;
    });
    return pending.finally(() => options.outputFlowControl?.resumeOutput());
  }

  /** A permission request means the agent is deliberately waiting on the
   * person. Do not treat that human decision time as agent silence. */
  private suspendPromptDeadline(sessionId: string): (() => void) | undefined {
    return this.promptActivity.get(sessionId)?.suspend();
  }

  /** A coding turn can legitimately exceed a minute. Bound silence, not work:
   * each native session update renews the liveness deadline while a silent peer
   * still fails predictably and can be cancelled by the user. */
  private waitForPromptActivity<T>(sessionId: string, operation: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let suspensions = 0;
      let timer: ReturnType<typeof setTimeout>;
      const finish = (result: { value?: T; error?: unknown }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.promptActivity.delete(sessionId);
        if ('error' in result) reject(result.error);
        else resolve(result.value as T);
      };
      const renew = (): void => {
        if (settled || suspensions > 0) return;
        clearTimeout(timer);
        timer = setTimeout(
          () => finish({ error: new AcpTransportError('The coding agent stopped making progress.') }),
          this.requestTimeoutMs,
        );
        (timer as unknown as { unref?: () => void }).unref?.();
      };
      const suspend = (): (() => void) => {
        suspensions += 1;
        clearTimeout(timer);
        let resumed = false;
        return () => {
          if (resumed || settled) return;
          resumed = true;
          suspensions -= 1;
          if (suspensions === 0) renew();
        };
      };
      this.promptActivity.set(sessionId, { renew, suspend });
      renew();
      void operation.then(
        (value) => finish({ value }),
        (error: unknown) => finish({ error }),
      );
    });
  }
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new AcpTransportError(message)), timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    void operation.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** A user-safe error raised by the shared ACP transport. */
export class AcpTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AcpTransportError';
  }
}
