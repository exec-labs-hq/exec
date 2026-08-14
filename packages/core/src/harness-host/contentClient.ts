import { open, type FileHandle } from 'node:fs/promises';
import { createHash, type Hash } from 'node:crypto';

import { decodeHostFrame, encodeFrame } from './codec.js';
import type {
  ContentAbortRequest,
  ContentCloseRequest,
  ContentFinalizedResult,
  ContentGrantResult,
  ContentOpenRequest,
  HarnessContentRequest,
  HarnessContentRequestMsg,
  HarnessContentResponse,
  HarnessFailure,
} from './protocol.js';
import type { ArtifactContentWriter } from './transcriptV2.js';

const MAX_PENDING_CONTENT_REQUESTS = 8;
const CONTENT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_CONTENT_CHUNK_BYTES = 256 * 1024;

type Pending = {
  resolve: (response: HarnessContentResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class ContentRequestError extends Error {
  constructor(readonly failure: HarnessFailure) {
    super(failure.message);
    this.name = 'ContentRequestError';
  }
}

export class HostContentClient {
  private readonly pending = new Map<string, Pending>();
  private readonly writers = new Set<HostContentWriter>();
  private nextId = 0;
  private closed = false;

  constructor(
    private readonly send: (line: string) => Promise<void>,
    private readonly requestTimeoutMs = CONTENT_REQUEST_TIMEOUT_MS,
  ) {}

  async open(request: Omit<ContentOpenRequest, 'op'>): Promise<ArtifactContentWriter> {
    const response = await this.request({ ...request, op: 'content.open' });
    if (response.op === 'content.finalized') {
      return new ReusedContentWriter(response);
    }
    if (response.op !== 'content.grant') throw new Error('invalid content grant response');
    try {
      const handle = await open(response.stagingPath, 'r+');
      const writer = new HostContentWriter(
        this,
        handle,
        response,
        request.bindingGeneration,
        request.execTurnId,
      );
      this.writers.add(writer);
      return writer;
    } catch (error) {
      await this.request({
        op: 'content.abort',
        sessionId: response.sessionId,
        bindingGeneration: request.bindingGeneration,
        execTurnId: request.execTurnId,
        artifactStreamKey: response.artifactStreamKey,
        capabilityToken: response.capabilityToken,
      }).catch(() => undefined);
      throw error;
    }
  }

  acceptLine(line: string): boolean {
    const decoded = decodeHostFrame(line.trim());
    if (!decoded.ok || decoded.frame.t !== 'content_response') return false;
    const pending = this.pending.get(decoded.frame.id);
    if (!pending) return true;
    this.pending.delete(decoded.frame.id);
    clearTimeout(pending.timer);
    if (decoded.frame.ok && decoded.frame.payload) pending.resolve(decoded.frame.payload);
    else
      pending.reject(
        new ContentRequestError(
          decoded.frame.error ?? {
            code: 'internal_error',
            message: 'Exec could not save local output.',
            retryable: true,
          },
        ),
      );
    return true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('content transport closed'));
    }
    this.pending.clear();
    const writers = [...this.writers];
    this.writers.clear();
    await Promise.all(writers.map((writer) => writer.forceClose()));
  }

  writerSettled(writer: HostContentWriter): void {
    this.writers.delete(writer);
  }

  request(payload: HarnessContentRequest): Promise<HarnessContentResponse> {
    if (this.closed) return Promise.reject(new Error('content transport closed'));
    if (this.pending.size >= MAX_PENDING_CONTENT_REQUESTS) {
      return Promise.reject(new Error('content request capacity reached'));
    }
    const id = `content-${++this.nextId}`;
    const frame: HarnessContentRequestMsg = { t: 'content_request', id, payload };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('content request timed out'));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      void this.send(encodeFrame(frame)).catch((error: unknown) => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        clearTimeout(pending.timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }
}

class ReusedContentWriter implements ArtifactContentWriter {
  private bytes = 0;
  private settled = false;

  constructor(private readonly finalized: ContentFinalizedResult) {}

  async write(chunk: Uint8Array): Promise<void> {
    if (this.settled) throw new Error('content writer is closed');
    if (chunk.byteLength > MAX_CONTENT_CHUNK_BYTES) throw new Error('content chunk is too large');
    if (this.bytes + chunk.byteLength > this.finalized.byteCount) {
      throw new Error('replayed content exceeds the durable artifact size');
    }
    this.bytes += chunk.byteLength;
  }

  async close(): Promise<ContentFinalizedResult> {
    if (this.settled) throw new Error('content writer is closed');
    this.settled = true;
    if (this.bytes !== this.finalized.byteCount) {
      throw new Error('replayed content does not match the durable artifact size');
    }
    return this.finalized;
  }

  async abort(): Promise<ContentFinalizedResult> {
    if (this.settled) throw new Error('content writer is closed');
    this.settled = true;
    return this.finalized;
  }
}

export class HostContentWriter {
  private readonly digest: Hash = createHash('sha256');
  private bytes = 0;
  private settled = false;

  constructor(
    private readonly client: HostContentClient,
    private readonly handle: FileHandle,
    private readonly grant: ContentGrantResult,
    private readonly bindingGeneration: number,
    private readonly execTurnId: string,
  ) {}

  async write(chunk: Uint8Array): Promise<void> {
    if (this.settled) throw new Error('content writer is closed');
    if (chunk.byteLength === 0) return;
    if (chunk.byteLength > MAX_CONTENT_CHUNK_BYTES) throw new Error('content chunk is too large');
    if (this.bytes + chunk.byteLength > this.grant.maximumBytes) {
      throw new Error('content exceeds granted byte limit');
    }
    let offset = 0;
    while (offset < chunk.byteLength) {
      const result = await this.handle.write(
        chunk,
        offset,
        chunk.byteLength - offset,
        this.bytes + offset,
      );
      if (result.bytesWritten === 0) throw new Error('content write made no progress');
      offset += result.bytesWritten;
    }
    this.digest.update(chunk);
    this.bytes += chunk.byteLength;
  }

  async close(): Promise<ContentFinalizedResult> {
    if (this.settled) throw new Error('content writer is closed');
    this.settled = true;
    await this.handle.sync();
    await this.handle.close();
    this.client.writerSettled(this);
    const request: ContentCloseRequest = {
      op: 'content.close',
      sessionId: this.grant.sessionId,
      bindingGeneration: this.bindingGeneration,
      execTurnId: this.execTurnId,
      artifactStreamKey: this.grant.artifactStreamKey,
      capabilityToken: this.grant.capabilityToken,
      byteCount: this.bytes,
      sha256: this.digest.digest('hex'),
    };
    const response = await this.client.request(request);
    if (response.op !== 'content.finalized') throw new Error('invalid content close response');
    return response;
  }

  async abort(): Promise<ContentFinalizedResult> {
    if (this.settled) throw new Error('content writer is closed');
    this.settled = true;
    await this.handle.sync().catch(() => undefined);
    await this.handle.close().catch(() => undefined);
    this.client.writerSettled(this);
    const request: ContentAbortRequest = {
      op: 'content.abort',
      sessionId: this.grant.sessionId,
      bindingGeneration: this.bindingGeneration,
      execTurnId: this.execTurnId,
      artifactStreamKey: this.grant.artifactStreamKey,
      capabilityToken: this.grant.capabilityToken,
    };
    const response = await this.client.request(request);
    if (response.op !== 'content.finalized') throw new Error('invalid content abort response');
    return response;
  }

  async forceClose(): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    await this.handle.close().catch(() => undefined);
  }
}
