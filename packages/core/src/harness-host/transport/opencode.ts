/**
 * Supervised OpenCode loopback server and its narrow HTTP/SSE client.
 *
 * OpenCode's documented integration surface is a local HTTP server, not ACP.
 * This transport keeps that port and its per-launch basic-auth secret inside the
 * Harness Host process. The renderer never receives either value.
 */

import { randomBytes, randomInt } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';

import { allowlistedEnvironment, type SpawnFn } from './childProcessChannel.js';
import { attachOpenCodeMcp } from './opencodeMcp.js';

const LOOPBACK_HOST = '127.0.0.1';
const DEFAULT_START_TIMEOUT_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const MAX_SSE_EVENT_BYTES = 512 * 1024;

export interface OpenCodeServerOptions {
  readonly command: string;
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly logTag: string;
  readonly spawnFn?: SpawnFn;
  readonly log?: (message: string) => void;
  readonly portAttempts?: number;
  readonly startTimeoutMs?: number;
  readonly password?: string;
  readonly onClosed?: () => void;
  /** Retained Canvas mode changes diagnostic copy only. */
  readonly canvasOnly?: true;
}

export interface OpenCodeLocalMcpConfig {
  readonly type: 'local';
  readonly command: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly cwd?: string;
}

export interface OpenCodeRemoteMcpConfig {
  readonly type: 'remote';
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly oauth: false;
}

export type OpenCodeMcpConfig = OpenCodeLocalMcpConfig | OpenCodeRemoteMcpConfig;
/** `canvas` is a fresh, exactly named Exec descriptor. `exec` is Exec's own server. `saved` is
 * a person's own server. The last two replace a same-name server for this child only. */
export type OpenCodeMcpKind = 'canvas' | 'exec' | 'saved';

/** A small, explicit representation of the OpenCode endpoints this product uses. */
export interface OpenCodeConnection {
  attachMcp?(name: string, config: OpenCodeMcpConfig, kind?: OpenCodeMcpKind): Promise<void>;
  health(): Promise<{ healthy: boolean; version?: string }>;
  createSession(): Promise<OpenCodeSession>;
  getSession(sessionId: string): Promise<OpenCodeSession>;
  /** Removes a conversation and its stored messages. */
  deleteSession(sessionId: string): Promise<void>;
  listMessages(sessionId: string, limit?: number): Promise<OpenCodeMessage[]>;
  listCommands(): Promise<OpenCodeCommand[]>;
  listModels(): Promise<OpenCodeModelCatalog>;
  prompt(sessionId: string, body: OpenCodePrompt): Promise<void>;
  command(sessionId: string, body: OpenCodeCommandRequest): Promise<void>;
  abort(sessionId: string): Promise<void>;
  respondPermission(sessionId: string, permissionId: string, response: OpenCodePermissionResponse): Promise<void>;
  events(signal: AbortSignal, onEvent: (event: unknown) => void | Promise<void>): Promise<void>;
  close(): Promise<void>;
}

export interface OpenCodeSession {
  readonly id: string;
}

export interface OpenCodeMessage {
  readonly info: unknown;
  readonly parts: readonly unknown[];
}

export interface OpenCodeCommand {
  readonly name: string;
  readonly description?: string;
}

export interface OpenCodeProvider {
  readonly id: string;
  readonly name?: string;
  readonly models?: Readonly<Record<string, {
    readonly id?: string;
    readonly name?: string;
    /**
     * Model variants, keyed weakest first by OpenCode's own catalog.
     *
     * This is how OpenCode expresses reasoning effort: a variant name is what
     * `prompt.variant` takes, and the body behind it is the provider payload
     * (`{"reasoningEffort":"high"}` and friends) that Exec never has to read.
     * Absent means this model has no effort to choose.
     */
    readonly variants?: Readonly<Record<string, unknown>>;
  }>>;
}

/** The configured providers and per-provider defaults exposed by OpenCode. */
export interface OpenCodeModelCatalog {
  readonly providers: readonly OpenCodeProvider[];
  readonly defaultModels: Readonly<Record<string, string>>;
}

export interface OpenCodePrompt {
  readonly messageID?: string;
  readonly parts: readonly [{ readonly type: 'text'; readonly text: string }];
  readonly model?: { readonly providerID: string; readonly modelID: string };
  /** One of the selected model's variant names. OpenCode's reasoning effort. */
  readonly variant?: string;
}

export interface OpenCodeCommandRequest {
  readonly messageID?: string;
  readonly command: string;
  readonly arguments: string;
  readonly model?: string;
}

export interface OpenCodePermissionResponse {
  readonly response: 'once' | 'always' | 'reject';
}

export type FetchFn = typeof fetch;

/**
 * A one-conversation OpenCode server.
 *
 * A fresh random high port is attempted each time. Basic authentication makes a
 * same-machine port race harmless, and bounded retries turn a collision into a
 * controlled start failure instead of an indefinite wait.
 */
export class OpenCodeServer implements OpenCodeConnection {
  private readonly child: ChildProcess;
  private readonly client: OpenCodeHttpClient;
  private readonly logSink: (message: string) => void;
  private closed = false;
  private cleanupConfirmed = false;
  private closeAttempt: Promise<void> | undefined;
  private spawnFailed = false;
  private active = false;

  private constructor(
    private readonly options: OpenCodeServerOptions,
    port: number,
    password: string,
  ) {
    this.logSink = options.log ?? ((message) => process.stderr.write(`${message}\n`));
    const spawnFn = options.spawnFn ?? spawn;
    this.child = spawnFn(options.command, ['serve', '--hostname', LOOPBACK_HOST, '--port', String(port)], {
      cwd: options.cwd,
      env: {
        ...allowlistedEnvironment(),
        ...(options.env ?? {}),
        OPENCODE_SERVER_USERNAME: 'exec',
        OPENCODE_SERVER_PASSWORD: password,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    });
    this.client = new OpenCodeHttpClient(`http://${LOOPBACK_HOST}:${port}`, password);
    this.child.stdout?.on('data', (chunk: Buffer | string) => this.logOutput('stdout', chunk));
    this.child.stderr?.on('data', (chunk: Buffer | string) => this.logOutput('stderr', chunk));
    this.child.on('error', (error) => {
      this.spawnFailed = this.child.pid === undefined;
      this.finish(this.options.canvasOnly ? 'OpenCode could not start.' : `could not start OpenCode: ${error.message}`);
    });
    this.child.on('exit', (code, signal) => {
      this.finish(signal ? `OpenCode stopped (${signal})` : `OpenCode exited (code ${code ?? 0})`);
    });
  }

  static async start(options: OpenCodeServerOptions): Promise<OpenCodeServer> {
    const attempts = options.portAttempts ?? 3;
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const server = new OpenCodeServer(
        options,
        randomInt(49_152, 65_535),
        options.password ?? randomBytes(32).toString('base64url'),
      );
      try {
        await server.waitForHealthy(options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);
        server.activate();
        return server;
      } catch (error) {
        lastError = error;
        const cleanupAttempt = server.close();
        try {
          await cleanupAttempt;
        } catch {
          // An uncertain child still owns this launch slot; do not spawn another.
          throw new OpenCodeStartupCleanupError(
            'Exec could not finish closing this OpenCode conversation.', server, cleanupAttempt,
          );
        }
      }
    }
    throw new OpenCodeTransportError(
      options.canvasOnly ? 'OpenCode did not become ready.'
        : lastError instanceof Error ? lastError.message : 'OpenCode did not become ready.',
    );
  }

  attachMcp(name: string, config: OpenCodeMcpConfig, kind?: OpenCodeMcpKind): Promise<void> {
    return this.client.attachMcp(name, config, kind);
  }
  health(): Promise<{ healthy: boolean; version?: string }> { return this.client.health(); }
  createSession(): Promise<OpenCodeSession> { return this.client.createSession(); }
  getSession(sessionId: string): Promise<OpenCodeSession> { return this.client.getSession(sessionId); }
  deleteSession(sessionId: string): Promise<void> { return this.client.deleteSession(sessionId); }
  listMessages(sessionId: string, limit?: number): Promise<OpenCodeMessage[]> {
    return this.client.listMessages(sessionId, limit);
  }
  listCommands(): Promise<OpenCodeCommand[]> { return this.client.listCommands(); }
  listModels(): Promise<OpenCodeModelCatalog> { return this.client.listModels(); }
  prompt(sessionId: string, body: OpenCodePrompt): Promise<void> { return this.client.prompt(sessionId, body); }
  command(sessionId: string, body: OpenCodeCommandRequest): Promise<void> { return this.client.command(sessionId, body); }
  abort(sessionId: string): Promise<void> { return this.client.abort(sessionId); }
  respondPermission(sessionId: string, permissionId: string, response: OpenCodePermissionResponse): Promise<void> {
    return this.client.respondPermission(sessionId, permissionId, response);
  }
  events(signal: AbortSignal, onEvent: (event: unknown) => void | Promise<void>): Promise<void> {
    return this.client.events(signal, onEvent);
  }

  close(): Promise<void> {
    if (this.cleanupConfirmed) return Promise.resolve();
    if (this.closeAttempt) return this.closeAttempt;
    const attempt = this.closeChild().finally(() => {
      if (this.closeAttempt === attempt) this.closeAttempt = undefined;
    });
    this.closeAttempt = attempt;
    return attempt;
  }

  private async closeChild(): Promise<void> {
    this.closed = true;
    if (this.spawnFailed && this.child.pid === undefined) {
      this.cleanupConfirmed = true;
      return;
    }
    if (!hasExited(this.child)) this.child.kill('SIGTERM');
    await waitForExit(this.child, 2_000);
    if (!hasExited(this.child)) {
      this.child.kill('SIGKILL');
      await waitForExit(this.child, 500);
    }
    if (!hasExited(this.child)) {
      throw new OpenCodeTransportError('OpenCode did not stop. Close this coding conversation again.');
    }
    this.cleanupConfirmed = true;
  }

  private async waitForHealthy(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        const health = await this.client.health(400);
        if (health.healthy) return;
      } catch (error) {
        lastError = error;
      }
      await delay(50);
    }
    throw new OpenCodeTransportError(
      this.options.canvasOnly ? 'OpenCode did not become ready.'
        : lastError instanceof Error ? lastError.message : 'OpenCode did not become ready.',
    );
  }

  private finish(message: string): void {
    if (this.closed) return;
    this.closed = true;
    this.log(message);
    // A failed startup attempt is discarded and retried internally. It must
    // not poison the adapter session that will use a later successful server.
    if (this.active) this.options.onClosed?.();
  }

  private activate(): void {
    this.active = true;
  }

  private logOutput(source: 'stdout' | 'stderr', chunk: Buffer | string): void {
    if (this.options.canvasOnly) {
      if (chunk.length > 0) this.log(`OpenCode wrote ${source}.`);
      return;
    }
    const text = String(chunk).trim();
    if (text !== '') this.log(`${source}: ${text}`);
  }

  private log(message: string): void {
    this.logSink(`[${this.options.logTag}] ${message}`);
  }
}

/** Host-only HTTP client. It carries the loopback credential on every request. */
export class OpenCodeHttpClient implements OpenCodeConnection {
  constructor(
    private readonly baseUrl: string,
    password: string,
    private readonly fetchFn: FetchFn = fetch,
  ) {
    this.authorization = `Basic ${Buffer.from(`exec:${password}`).toString('base64')}`;
  }

  private readonly authorization: string;

  async attachMcp(name: string, config: OpenCodeMcpConfig, kind: OpenCodeMcpKind = 'canvas'): Promise<void> {
    try {
      await attachOpenCodeMcp(this.baseUrl, this.authorization, this.fetchFn, name, config, kind);
    } catch {
      throw new OpenCodeTransportError('OpenCode could not connect its Exec tools.');
    }
  }

  async health(timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<{ healthy: boolean; version?: string }> {
    return this.request('/global/health', { method: 'GET' }, timeoutMs);
  }

  async createSession(): Promise<OpenCodeSession> {
    return this.request('/session', { method: 'POST', body: JSON.stringify({}) });
  }

  async getSession(sessionId: string): Promise<OpenCodeSession> {
    return this.request(`/session/${encodeURIComponent(sessionId)}`, { method: 'GET' });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.request(`/session/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  }

  async listMessages(sessionId: string, limit = 100): Promise<OpenCodeMessage[]> {
    const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    return this.request(
      `/session/${encodeURIComponent(sessionId)}/message?limit=${boundedLimit}`,
      { method: 'GET' },
    );
  }

  async listCommands(): Promise<OpenCodeCommand[]> {
    return this.request('/command', { method: 'GET' });
  }

  async listModels(): Promise<OpenCodeModelCatalog> {
    // `/provider` describes every provider OpenCode knows about. The native
    // model picker uses the configured subset and its defaults instead.
    const result = await this.request<{
      providers?: OpenCodeProvider[];
      default?: Record<string, string>;
    }>('/config/providers', { method: 'GET' });
    return {
      providers: result.providers ?? [],
      defaultModels: result.default ?? {},
    };
  }

  async prompt(sessionId: string, body: OpenCodePrompt): Promise<void> {
    await this.request(`/session/${encodeURIComponent(sessionId)}/prompt_async`, {
      method: 'POST', body: JSON.stringify(body),
    });
  }

  async command(sessionId: string, body: OpenCodeCommandRequest): Promise<void> {
    await this.request(`/session/${encodeURIComponent(sessionId)}/command`, {
      method: 'POST', body: JSON.stringify(body),
    });
  }

  async abort(sessionId: string): Promise<void> {
    await this.request(`/session/${encodeURIComponent(sessionId)}/abort`, { method: 'POST' });
  }

  async respondPermission(
    sessionId: string,
    permissionId: string,
    response: OpenCodePermissionResponse,
  ): Promise<void> {
    await this.request(
      `/session/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`,
      { method: 'POST', body: JSON.stringify(response) },
    );
  }

  async events(
    signal: AbortSignal,
    onEvent: (event: unknown) => void | Promise<void>,
  ): Promise<void> {
    const response = await this.fetchFn(`${this.baseUrl}/event`, {
      method: 'GET',
      headers: { Authorization: this.authorization, Accept: 'text/event-stream' },
      signal,
    });
    if (!response.ok || !response.body) throw new OpenCodeTransportError('OpenCode could not open its event stream.');
    for await (const data of parseSse(response.body, signal)) {
      let event: unknown;
      try {
        event = JSON.parse(data);
      } catch {
        // A malformed event from a vendor server is never allowed to tear down
        // every active conversation. Ignore it and keep the authoritative
        // stream alive.
        continue;
      }
      await onEvent(event);
    }
  }

  async close(): Promise<void> {}

  private async request<T>(path: string, init: RequestInit, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          Authorization: this.authorization,
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers,
        },
        signal: controller.signal,
      });
      if (!response.ok) throw new OpenCodeTransportError('OpenCode rejected a local request.');
      if (response.status === 204) return undefined as T;
      return await response.json() as T;
    } catch (error) {
      if (error instanceof OpenCodeTransportError) throw error;
      throw new OpenCodeTransportError('OpenCode did not respond to a local request.');
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Parse a bounded UTF-8 Server-Sent Event stream into `data:` payloads. */
export async function* parseSse(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines: string[] = [];
  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      if (buffer.length > MAX_SSE_EVENT_BYTES) throw new OpenCodeTransportError('OpenCode sent an oversized event.');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line === '') {
          if (dataLines.length > 0) yield dataLines.join('\n');
          dataLines = [];
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
        newline = buffer.indexOf('\n');
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
}

/** User-safe transport error. It never contains a local port, URL, or password. */
export class OpenCodeTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenCodeTransportError';
  }
}

/** Internal ownership only; no connection or failed vendor detail is serializable. */
export class OpenCodeStartupCleanupError extends OpenCodeTransportError {
  readonly cleanupConnection!: OpenCodeConnection;
  readonly cleanupAttempt!: Promise<void>;

  constructor(message: string, cleanupConnection: OpenCodeConnection, cleanupAttempt: Promise<void>) {
    super(message);
    Object.defineProperties(this, {
      cleanupConnection: { value: cleanupConnection, enumerable: false },
      cleanupAttempt: { value: cleanupAttempt, enumerable: false },
    });
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (hasExited(child)) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      child.off('exit', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once('exit', finish);
  });
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}
