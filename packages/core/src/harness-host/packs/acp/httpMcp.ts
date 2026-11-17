/** Private HTTP delivery for ACP vendors that refuse client-supplied stdio servers. */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type * as acp from '@agentclientprotocol/sdk';
import { MAX_MCP_MESSAGE_BYTES } from '../../transport/mcpStdioTransport.js';
import { AcpStartupCleanupError } from '../../transport/acp.js';
import { HttpMcpEndpoint } from './httpMcpEndpoint.js';

const MAX_CALLS = 8;
const MAX_HTTP = 32;
export interface AcpHttpMcp {
  readonly servers: acp.McpServer[];
  onDisconnected(callback: () => void): void;
  close(): Promise<void>;
}

export async function openAcpHttpMcp(servers: readonly acp.McpServer[], cwd: string): Promise<AcpHttpMcp> {
  const owner = new HttpMcpOwner();
  try {
    return await owner.open(servers, cwd);
  } catch {
    const attempt = owner.close();
    try { await attempt; } catch {
      throw new AcpStartupCleanupError('Exec could not close the connected tools.', () => owner.close(), attempt);
    }
    throw new Error('The connected tools could not be started.');
  }
}

class HttpMcpOwner {
  private readonly endpoints: HttpMcpEndpoint[] = [];
  private readonly sockets = new Set<Socket>();
  private readonly bearer = `Bearer ${randomBytes(32).toString('base64url')}`;
  private readonly http = createServer((request, response) => {
    void this.handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  private stopped = false;
  private closeAttempt?: Promise<void>;
  private listening = false;
  private requests = 0;
  private calls = 0;
  private failed = false;
  private failureCallback?: () => void;

  constructor() {
    this.http.maxConnections = MAX_HTTP;
    this.http.requestTimeout = 10_000;
    this.http.headersTimeout = 5_000;
    this.http.keepAliveTimeout = 1_000;
    this.http.on('connection', socket => {
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
  }

  async open(servers: readonly acp.McpServer[], cwd: string): Promise<AcpHttpMcp> {
    if (servers.length > 17) throw new Error('Too many connected tools.');
    const prepared = await Promise.allSettled(servers.map(async descriptor => {
      if ('type' in descriptor) return descriptor;
      const endpoint = new HttpMcpEndpoint(descriptor, cwd, () => {
        if (this.stopped) return;
        this.failed = true;
        void this.close().catch(() => undefined);
        this.failureCallback?.();
      });
      const index = this.endpoints.push(endpoint) - 1;
      await endpoint.start();
      return { name: descriptor.name, type: 'http' as const, url: `/mcp/${index}`,
        headers: [{ name: 'Authorization', value: this.bearer }] };
    }));
    if (prepared.some(result => result.status === 'rejected')) throw new Error('Connected tools did not start.');
    const converted = prepared.map(result => {
      if (result.status === 'rejected') throw new Error('Connected tools did not start.');
      return result.value;
    });
    if (this.stopped) throw new Error('Connected tools stopped during startup.');
    if (this.endpoints.length === 0) return this.result(converted);
    await new Promise<void>((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(0, '127.0.0.1', () => { this.http.off('error', reject); this.listening = true; resolve(); });
    });
    const address = this.http.address();
    if (!address || typeof address === 'string') throw new Error('Tool listener is unavailable.');
    if (this.stopped) throw new Error('Connected tools stopped during startup.');
    return this.result(converted.map(descriptor => 'type' in descriptor && descriptor.type === 'http'
      && descriptor.url.startsWith('/mcp/')
      ? { ...descriptor, url: `http://127.0.0.1:${address.port}${descriptor.url}` } : descriptor));
  }

  private result(servers: acp.McpServer[]): AcpHttpMcp {
    return { servers, close: () => this.close(), onDisconnected: callback => {
      this.failureCallback = callback;
      if (this.failed) callback();
    } };
  }

  close(): Promise<void> {
    this.stopped = true;
    if (this.closeAttempt) return this.closeAttempt;
    const attempt = (async () => {
      for (const socket of this.sockets) socket.destroy();
      if (this.listening) {
        await new Promise<void>(resolve => this.http.close(() => resolve()));
        this.listening = false;
      }
      const results = await Promise.allSettled(this.endpoints.map(endpoint => endpoint.close()));
      if (results.some(result => result.status === 'rejected')) throw new Error('Connected tools did not stop.');
    })().finally(() => { if (this.closeAttempt === attempt) this.closeAttempt = undefined; });
    this.closeAttempt = attempt;
    return attempt;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const finish = (status: number) => { response.writeHead(status); response.end(); request.resume(); };
    if (this.stopped) return finish(503);
    const address = this.http.address();
    if (request.headers.origin !== undefined || !address || typeof address === 'string'
      || request.headers.host !== `127.0.0.1:${address.port}`) return finish(403);
    const supplied = Buffer.from(request.headers.authorization ?? '');
    const expected = Buffer.from(this.bearer);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return finish(401);
    const index = /^\/mcp\/(\d+)$/.exec(request.url ?? '')?.[1];
    const endpoint = index === undefined ? undefined : this.endpoints[Number(index)];
    if (!endpoint) return finish(404);
    if (this.requests >= MAX_HTTP) return finish(429);
    this.requests += 1;
    try {
      let body: unknown;
      if (request.method === 'POST') {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > MAX_MCP_MESSAGE_BYTES) return finish(413);
          chunks.push(Buffer.from(chunk));
        }
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return finish(400); }
      }
      const suppliedSession = request.headers['mcp-session-id'];
      let session = typeof suppliedSession === 'string' ? endpoint.sessions.get(suppliedSession) : undefined;
      if (suppliedSession !== undefined && (!session || session.retired)) return finish(404);
      if (!session) {
        if (!body || typeof body !== 'object' || !('method' in body) || body.method !== 'initialize') return finish(400);
        session = await endpoint.createSession({
          enter: () => { if (this.stopped || this.calls >= MAX_CALLS) return false; this.calls += 1; return true; },
          leave: () => { this.calls -= 1; },
        });
        if (!session) return finish(429);
      }
      try { await session.transport.handleRequest(request, response, body); }
      finally { if (!session.transport.sessionId) await endpoint.retire(session); }
    } finally { this.requests -= 1; }
  }
}

