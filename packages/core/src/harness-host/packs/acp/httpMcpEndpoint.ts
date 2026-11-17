/** One owned stdio MCP peer and its bounded HTTP protocol sessions. */
import { randomUUID } from 'node:crypto';
import type * as acp from '@agentclientprotocol/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError,
  ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { McpStdioTransport, MAX_MCP_MESSAGE_BYTES } from '../../transport/mcpStdioTransport.js';

const STARTUP_MS = 8_000;
const CALL_MS = 125_000;
interface HttpSession { server: Server; transport: StreamableHTTPServerTransport; active: number; retired: boolean }
export interface HttpMcpCallGate { enter(): boolean; leave(): void }

export class HttpMcpEndpoint {
  readonly client = new Client({ name: 'exec-acp', version: '1' }, { capabilities: {} });
  readonly child: McpStdioTransport;
  readonly sessions = new Map<string, HttpSession>();
  private opening = false;
  private closed = false;

  constructor(readonly descriptor: acp.McpServerStdio, cwd: string, private readonly disconnected: () => void) {
    this.child = new McpStdioTransport({ command: descriptor.command, args: descriptor.args, cwd,
      env: Object.fromEntries(descriptor.env.map(row => [row.name, row.value])),
      logTag: 'acp-mcp', log: () => undefined, privateDiagnostics: true, exitRequired: true });
  }

  async start(): Promise<void> {
    await this.client.connect(this.child, { timeout: STARTUP_MS, maxTotalTimeout: STARTUP_MS });
    this.client.onclose = this.disconnected;
    if (Buffer.byteLength(this.client.getInstructions() ?? '') > MAX_MCP_MESSAGE_BYTES) {
      throw new Error('Tool guidance is too large.');
    }
    this.client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      await Promise.allSettled([...this.sessions.values()].map(session => session.server.sendToolListChanged()));
    });
  }

  async createSession(gate: HttpMcpCallGate): Promise<HttpSession | undefined> {
    if (this.opening || this.closed) return undefined;
    this.opening = true;
    try { return await this.openSession(gate); }
    finally { this.opening = false; }
  }

  private async openSession(gate: HttpMcpCallGate): Promise<HttpSession | undefined> {
    // TCP close need not send DELETE. Retire an idle old session, never a running action.
    if (this.sessions.size >= 2) {
      const previous = [...this.sessions.values()].find(session => session.active === 0);
      if (!previous) return undefined;
      await this.retire(previous);
    }
    if (this.closed) return undefined;
    const id = randomUUID();
    const server = new Server({ name: this.descriptor.name, version: '1' }, {
      capabilities: { tools: { listChanged: true } },
      ...(this.client.getInstructions() ? { instructions: this.client.getInstructions() } : {}),
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => id,
      enableJsonResponse: true, onsessionclosed: async () => {
        const existing = this.sessions.get(id);
        if (existing) await this.retire(existing);
      } });
    const session = { server, transport, active: 0, retired: false };
    this.sessions.set(id, session);
    server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
      if (session.retired) throw unavailable();
      session.active += 1;
      try { return await this.client.listTools(request.params, { signal: extra.signal, timeout: STARTUP_MS }); }
      catch { throw unavailable(); }
      finally { session.active -= 1; }
    });
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      if (session.retired || !gate.enter()) throw unavailable();
      session.active += 1;
      try { return await this.client.callTool(request.params, undefined, { signal: extra.signal,
        timeout: CALL_MS, maxTotalTimeout: CALL_MS, resetTimeoutOnProgress: false }); }
      catch { throw unavailable(); }
      finally { session.active -= 1; gate.leave(); }
    });
    try { await server.connect(transport); }
    catch (error) { this.sessions.delete(id); await server.close(); throw error; }
    return session;
  }

  async retire(session: HttpSession): Promise<void> {
    session.retired = true;
    await session.server.close();
    for (const [id, current] of this.sessions) if (current === session) this.sessions.delete(id);
  }

  async close(): Promise<void> {
    this.closed = true;
    const results = await Promise.allSettled([
      ...[...this.sessions.values()].map(session => session.server.close()),
      this.client.close(), this.child.closeOwned(),
    ]);
    if (results.some(result => result.status === 'rejected')) throw new Error('Connected tools did not stop.');
    this.sessions.clear();
  }
}

function unavailable(): McpError {
  return new McpError(ErrorCode.InternalError, 'The connected tools are unavailable.');
}
