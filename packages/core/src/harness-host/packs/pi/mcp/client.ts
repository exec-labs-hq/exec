/** One conversation's first-party MCP client. Credentials never enter Pi. */
import { isAbsolute } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  CallToolResultSchema,
  ErrorCode,
  McpError,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { execMcpChildEnvironment, type ExecMcpServer } from '../../../mcp/execMcpServer.js';
import { MAX_MCP_MESSAGE_BYTES, PiMcpTransport, type PiMcpChannelFactory } from './clientTransport.js';
import { PiMcpCallError, fitsPiMcpCallFrames } from './wire.js';

const MAX_TOOLS = 256;
const MAX_IN_FLIGHT = 8;
const STARTUP_TIMEOUT_MS = 8_000;
const CALL_TIMEOUT_MS = 125_000;

export interface PiMcpClientOptions {
  readonly cwd: string;
  readonly onToolsChanged?: (tools: readonly Tool[]) => void;
  readonly onDisconnected?: () => void;
  readonly channelFactory?: PiMcpChannelFactory;
  readonly startupTimeoutMs?: number;
  readonly callTimeoutMs?: number;
}

export class PiMcpClient {
  private readonly sdk = new Client({ name: 'exec-pi', version: '1.0.0' }, { capabilities: {} });
  private transport?: PiMcpTransport;
  private catalog: Tool[] = [];
  private server?: ExecMcpServer;
  private connected = false;
  private closed = false;
  private inFlight = 0;
  private catalogRevision = 0;
  private refresh?: Promise<void>;
  private refreshAgain = false;
  private recoveryTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: PiMcpClientOptions) {
    this.sdk.onclose = () => {
      this.connected = false;
      clearTimeout(this.recoveryTimer);
      this.publish([]);
      this.options.onDisconnected?.();
    };
    this.sdk.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      void this.refreshTools().catch(() => undefined);
    });
  }

  get revision(): number { return this.catalogRevision; }
  get instructions(): string { return this.connected ? this.sdk.getInstructions() ?? '' : ''; }
  listTools(): readonly Tool[] { return this.catalog; }

  async connect(server: ExecMcpServer): Promise<void> {
    if (this.transport || this.closed) throw new Error('Exec tools have already started or stopped.');
    validateServer(server, this.options.cwd);
    this.server = server;
    this.transport = new PiMcpTransport({
      command: server.command,
      args: server.canvasOnly ? ['--canvas-only'] : [],
      cwd: this.options.cwd,
      env: execMcpChildEnvironment(server),
      logTag: 'pi-exec-mcp',
      log: () => undefined,
      exitRequired: true,
    }, this.options.channelFactory);
    const controller = new AbortController();
    const timeout = boundedTimeout(this.options.startupTimeoutMs, STARTUP_TIMEOUT_MS);
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      await this.sdk.connect(this.transport, { signal: controller.signal, timeout, maxTotalTimeout: timeout });
      if (this.sdk.getServerVersion()?.name !== 'exec') throw new Error('Exec tools are unavailable.');
      if (Buffer.byteLength(this.sdk.getInstructions() ?? '') > 262_144) throw new Error('Exec tool guidance is too large.');
      this.connected = true;
      await this.loadTools(controller.signal);
      // The trusted --canvas-only stub forwards MCP only after a Canvas principal
      // Welcome. Its offline fallback offers zero tools, including after refusal.
      if (server.canvasOnly && this.catalog.length === 0) throw new Error('Canvas tools are unavailable.');
    } catch (error) {
      this.connected = false;
      this.publish([]);
      try { await this.close(); } catch {
        throw new Error('Exec tools could not start and their process did not stop.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
    // Metadata never delays actions. The hub reauthorizes each call, including
    // withdrawals since this model-visible catalog was validated.
    if (signal?.aborted) throw new PiMcpCallError('cancelled_before_dispatch');
    if (!this.connected || this.closed) throw new PiMcpCallError('unavailable');
    if (!this.catalog.some((tool) => tool.name === name)) throw new PiMcpCallError('tool_withdrawn');
    if (this.inFlight >= MAX_IN_FLIGHT) throw new PiMcpCallError('concurrency_limit');
    if (!fitsPiMcpCallFrames(name, args)) throw new PiMcpCallError('request_too_large');
    this.inFlight += 1;
    try {
      const timeout = boundedTimeout(this.options.callTimeoutMs, CALL_TIMEOUT_MS);
      const result = await this.sdk.callTool({ name, arguments: args }, CallToolResultSchema, {
        ...(signal ? { signal } : {}), timeout, maxTotalTimeout: timeout, resetTimeoutOnProgress: false,
      });
      // SDK 1.30 declares its compatibility result union even with this schema.
      return CallToolResultSchema.parse(result);
    } catch (error) {
      if (signal?.aborted) throw new PiMcpCallError('cancelled_after_dispatch');
      if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
        throw new PiMcpCallError('timeout_after_dispatch');
      }
      if (!this.connected || this.closed) {
        throw new PiMcpCallError('disconnected_after_dispatch');
      }
      throw new PiMcpCallError('unavailable');
    } finally {
      this.inFlight -= 1;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.connected = false;
    clearTimeout(this.recoveryTimer);
    this.publish([]);
    // Retain the captured owner after failure so a later close retries the same child.
    await this.transport?.closeOwned();
  }

  private refreshTools(): Promise<void> {
    if (!this.connected || this.closed) return Promise.resolve();
    this.refreshAgain = true;
    if (this.refresh) return this.refresh;
    const attempt = (async () => {
      try {
        for (let batch = 0; batch < 2 && this.refreshAgain && this.connected && !this.closed; batch += 1) {
          this.refreshAgain = false;
          await this.loadTools();
        }
      } catch (error) {
        this.publish([]);
        throw error;
      }
    })().finally(() => {
      if (this.refresh === attempt) this.refresh = undefined;
      // A notification storm must yield to calls instead of extending their wait.
      if (this.refreshAgain && this.connected && !this.closed) this.scheduleRefresh();
    });
    this.refresh = attempt;
    return attempt;
  }

  private async loadTools(signal?: AbortSignal): Promise<void> {
    const tools: Tool[] = [];
    const names = new Set<string>();
    let cursor: string | undefined;
    let bytes = 0;
    for (let page = 0; page < 4; page += 1) {
      const result = await this.sdk.listTools(cursor ? { cursor } : {}, {
        ...(signal ? { signal } : {}), timeout: boundedTimeout(this.options.startupTimeoutMs, STARTUP_TIMEOUT_MS),
      });
      bytes += Buffer.byteLength(JSON.stringify(result));
      if (bytes > MAX_MCP_MESSAGE_BYTES) throw new Error('The Exec tool catalog is too large.');
      for (const tool of result.tools) {
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(tool.name) || names.has(tool.name) ||
            (this.server?.canvasOnly && !/^(canvas|video)_/.test(tool.name))) {
          throw new Error('The Exec tool catalog is invalid.');
        }
        names.add(tool.name);
        tools.push(tool);
        if (tools.length > MAX_TOOLS) throw new Error('The Exec tool catalog is too large.');
      }
      cursor = result.nextCursor;
      if (!cursor) {
        if (this.connected && !this.closed) this.publish(tools);
        return;
      }
    }
    throw new Error('The Exec tool catalog has too many pages.');
  }

  private publish(tools: Tool[]): void {
    clearTimeout(this.recoveryTimer);
    if (this.connected && !this.closed && tools.length === 0) {
      // The stub discovers a recovered hub only when it receives a request.
      // Metadata polling reconnects future calls without replaying any actions.
      this.scheduleRefresh();
    }
    if (JSON.stringify(tools) === JSON.stringify(this.catalog)) return;
    this.catalog = tools;
    this.catalogRevision += 1;
    this.options.onToolsChanged?.(tools);
  }

  private scheduleRefresh(): void {
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer = setTimeout(() => { void this.refreshTools().catch(() => undefined); }, 5_000);
    this.recoveryTimer.unref();
  }
}

function validateServer(server: ExecMcpServer, cwd: string): void {
  if (!isAbsolute(cwd) || !validPath(server.command) || (server.socket !== undefined && !validPath(server.socket)) ||
      (server.canvasOnly && !server.token) ||
      (server.token !== undefined && !/^[A-Za-z0-9_-]{1,256}$/.test(server.token))) {
    throw new Error('Exec tool access is invalid.');
  }
}

function validPath(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return value.length <= 4096 && isAbsolute(value) && !/[\u0000-\u001f]/.test(value);
}

function boundedTimeout(value: number | undefined, maximum: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.min(value, maximum) : maximum;
}
