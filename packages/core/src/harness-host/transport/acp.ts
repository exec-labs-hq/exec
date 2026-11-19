/**
 * Supervised Agent Client Protocol connection for Harness Host packs.
 *
 * This file deliberately owns only ACP transport concerns: process lifecycle,
 * protocol-version negotiation, request correlation, and agent-to-client
 * callbacks.  Kimi Code and Copilot map their own vendor semantics in their
 * individual packs; ACP is not a lowest-common-denominator harness adapter.
 */

import type * as acp from '@agentclientprotocol/sdk';

import { acpSdk, loadAcpSdk } from './acpSdk.js';

import { AcpChildProcess } from './acpChildProcess.js';
import { AcpTransportError } from './acpErrors.js';

/** Mirrors the Rust bridge request deadline so a silent ACP peer cannot wedge
 * the TypeScript host after Rust has given the renderer a recoverable error. */
export const DEFAULT_ACP_REQUEST_TIMEOUT_MS = 60_000;


export interface AcpClientOptions {
  readonly stream: acp.Stream | (() => acp.Stream | Promise<acp.Stream>);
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
  private initResponse: acp.InitializeResponse | null = null;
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
    const sdk = await loadAcpSdk();
    const clientRef: { current?: AcpClient } = {};
    const app = sdk
      .client({ name: 'Exec Harness Host' })
      .onNotification(sdk.methods.client.session.update, ({ params }) =>
        clientRef.current?.enqueueSessionUpdate(params, options) ?? options.onSessionUpdate(params))
      .onRequest(sdk.methods.client.session.requestPermission, async ({ params }) => {
        clientRef.current?.notePromptActivity(params.sessionId);
        const resumePromptDeadline = clientRef.current?.suspendPromptDeadline(params.sessionId);
        try {
          return await options.onPermissionRequest(params);
        } finally {
          resumePromptDeadline?.();
        }
      });
    const stream = typeof options.stream === 'function' ? await options.stream() : options.stream;
    const connection = app.connect(stream);
    connection.closed.then(() => options.onClosed?.()).catch(() => options.onClosed?.());
    const client = new AcpClient(connection, options.requestTimeoutMs ?? DEFAULT_ACP_REQUEST_TIMEOUT_MS);
    clientRef.current = client;
    await client.initialize();
    return client;
  }

  get initializeResult(): acp.InitializeResponse | null {
    return this.initResponse;
  }

  async authenticate(methodId: string): Promise<acp.AuthenticateResponse> {
    return withTimeout(
      this.connection.agent.request(acpSdk().methods.agent.authenticate, { methodId }),
      this.requestTimeoutMs,
      'The coding agent did not respond in time.',
    );
  }

  async newSession(request: acp.NewSessionRequest): Promise<acp.NewSessionResponse> {
    return withTimeout(this.connection.agent.request(acpSdk().methods.agent.session.new, request), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }

  async loadSession(request: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse> {
    const response = await withTimeout(this.connection.agent.request(acpSdk().methods.agent.session.load, request), this.requestTimeoutMs, 'The coding agent did not respond in time.');
    await this.sessionUpdateTail;
    return response;
  }

  async resumeSession(request: acp.ResumeSessionRequest): Promise<acp.ResumeSessionResponse> {
    return withTimeout(this.connection.agent.request(acpSdk().methods.agent.session.resume, request), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }

  async prompt(request: acp.PromptRequest): Promise<acp.PromptResponse> {
    const result = await this.waitForPromptActivity(
      request.sessionId,
      this.connection.agent.request(acpSdk().methods.agent.session.prompt, request),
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
    return withTimeout(this.connection.agent.request(acpSdk().methods.agent.session.setConfigOption, request), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }
  async setSessionMode(sessionId: string, modeId: string): Promise<acp.SetSessionModeResponse> {
    return withTimeout(
      this.connection.agent.request(acpSdk().methods.agent.session.setMode, { sessionId, modeId }),
      this.requestTimeoutMs,
      'The coding agent did not respond in time.',
    );
  }

  async setSessionModel(sessionId: string, modelId: string): Promise<unknown> {
    return withTimeout(
      this.connection.agent.request('session/set_model', { sessionId, modelId }),
      this.requestTimeoutMs,
      'The coding agent did not respond in time.',
    );
  }


  async closeSession(sessionId: string): Promise<void> {
    await withTimeout(this.connection.agent.request(acpSdk().methods.agent.session.close, { sessionId }), this.requestTimeoutMs, 'The coding agent did not respond in time.');
  }

  async deleteSession(sessionId: string): Promise<void> {
    await withTimeout(this.connection.agent.request(acpSdk().methods.agent.session.delete, { sessionId }),
      Math.min(this.requestTimeoutMs, 5_000), 'The coding agent did not remove the private session in time.');
  }

  async cancel(sessionId: string): Promise<void> {
    await this.connection.agent.notify(acpSdk().methods.agent.session.cancel, { sessionId });
  }

  close(error?: unknown): void {
    this.connection.close(error);
  }

  private async initialize(): Promise<void> {
    if (this.initialized) return;
    const result = await withTimeout(this.connection.agent.request(acpSdk().methods.agent.initialize, {
      protocolVersion: acpSdk().PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'Exec', version: '0.0.1' },
    }), this.requestTimeoutMs, 'The coding agent did not respond in time.');
    if (result.protocolVersion !== acpSdk().PROTOCOL_VERSION) {
      this.connection.close();
      throw new AcpTransportError('This coding agent uses an incompatible Agent Client Protocol version.');
    }
    this.initResponse = result;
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

export { AcpChildProcess, type AcpChildProcessOptions } from './acpChildProcess.js';
export { AcpStartupCleanupError, AcpTransportError } from './acpErrors.js';
