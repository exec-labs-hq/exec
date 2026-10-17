import assert from 'node:assert/strict';
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import { encodeFrame } from '../src/harness-host/codec.js';
import { ContentRequestError, HostContentClient } from '../src/harness-host/contentClient.js';
import type {
  HarnessContentRequestMsg,
  HarnessContentResponse,
  HarnessContentResponseMsg,
} from '../src/harness-host/protocol.js';

const openRequest = {
  sessionId: 'conversation-1',
  bindingGeneration: 7,
  execTurnId: 'turn-1',
  ownerCanonicalKey: 'tool:1',
  artifactStreamKey: 'stdout:1',
  blockKey: 'stdout',
  ordinal: 0,
  contentModelVersion: 1,
  semanticType: 'tool_output',
  label: 'Command output',
  revision: 1,
  mediaType: 'text/plain',
  relation: 'tool_output',
  maximumBytes: 1024,
} as const;

function response(client: HostContentClient, id: string, payload: HarnessContentResponse): void {
  const frame: HarnessContentResponseMsg = {
    t: 'content_response',
    id,
    ok: true,
    payload,
  };
  assert.equal(client.acceptLine(encodeFrame(frame)), true);
}

test('streams exact bytes through a Rust-named file and closes with its digest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-content-client-'));
  const stagingPath = join(root, 'grant.partial');
  await (await open(stagingPath, 'wx', 0o600)).close();
  const controls: HarnessContentRequestMsg[] = [];
  const client = new HostContentClient(async (line) => {
    const frame = JSON.parse(line) as HarnessContentRequestMsg;
    controls.push(frame);
    if (frame.payload.op === 'content.open') {
      queueMicrotask(() =>
        response(client, frame.id, {
          op: 'content.grant',
          sessionId: openRequest.sessionId,
          artifactStreamKey: openRequest.artifactStreamKey,
          stagingPath,
          capabilityToken: 'capability',
          maximumBytes: openRequest.maximumBytes,
          expiresAt: 100,
        }),
      );
    } else if (frame.payload.op === 'content.close') {
      queueMicrotask(() =>
        response(client, frame.id, {
          op: 'content.finalized',
          sessionId: openRequest.sessionId,
          artifactStreamKey: openRequest.artifactStreamKey,
          artifactId: 'artifact-1',
          byteCount: (frame.payload as { byteCount: number }).byteCount,
          complete: true,
        }),
      );
    }
  });

  try {
    const writer = await client.open(openRequest);
    await writer.write(Buffer.from('exact '));
    await writer.write(Buffer.from('output'));
    const finalized = await writer.close();

    assert.equal(await readFile(stagingPath, 'utf8'), 'exact output');
    assert.equal(finalized.artifactId, 'artifact-1');
    assert.equal(controls.length, 2);
    assert.equal(controls[1]?.payload.op, 'content.close');
    assert.deepEqual(controls[1]?.payload, {
      op: 'content.close',
      sessionId: 'conversation-1',
      bindingGeneration: 7,
      execTurnId: 'turn-1',
      artifactStreamKey: 'stdout:1',
      capabilityToken: 'capability',
      byteCount: 12,
      sha256: '812b0f4b63bc8bdb8d145982eeb4d0fc5ed99940ded23dc8edb4dccf9a59dfd4',
    });
  } finally {
    await client.close();
    await rm(root, { recursive: true });
  }
});

test('a finalized deterministic stream reuses its durable artifact without another file grant', async () => {
  let requests = 0;
  const client = new HostContentClient(async (line) => {
    const frame = JSON.parse(line) as HarnessContentRequestMsg;
    requests += 1;
    queueMicrotask(() => response(client, frame.id, {
      op: 'content.finalized',
      sessionId: openRequest.sessionId,
      artifactStreamKey: openRequest.artifactStreamKey,
      artifactId: 'artifact-existing',
      byteCount: 12,
      complete: true,
    }));
  });

  const writer = await client.open(openRequest);
  await writer.write(Buffer.from('exact output'));
  const finalized = await writer.close();

  assert.equal(requests, 1, 'replay must not ask Rust to close an already finalized stream');
  assert.equal(finalized.artifactId, 'artifact-existing');
  await client.close();
});

test('a 100 MiB file stream does not delay an unrelated control request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-content-large-'));
  const stagingPath = join(root, 'large.partial');
  await (await open(stagingPath, 'wx', 0o600)).close();
  const client = new HostContentClient(async (line) => {
    const frame = JSON.parse(line) as HarnessContentRequestMsg;
    if (frame.payload.op === 'content.open') {
      queueMicrotask(() =>
        response(client, frame.id, {
          op: 'content.grant',
          sessionId: openRequest.sessionId,
          artifactStreamKey: openRequest.artifactStreamKey,
          stagingPath,
          capabilityToken: 'capability',
          maximumBytes: 100 * 1024 * 1024,
          expiresAt: 100,
        }),
      );
    } else if (frame.payload.op === 'content.close') {
      queueMicrotask(() =>
        response(client, frame.id, {
          op: 'content.finalized',
          sessionId: openRequest.sessionId,
          artifactStreamKey: openRequest.artifactStreamKey,
          artifactId: 'artifact-large',
          byteCount: (frame.payload as { byteCount: number }).byteCount,
          complete: true,
        }),
      );
    } else {
      queueMicrotask(() =>
        response(client, frame.id, {
          op: 'content.finalized',
          sessionId: frame.payload.sessionId,
          artifactStreamKey: frame.payload.artifactStreamKey,
          byteCount: 0,
          complete: false,
        }),
      );
    }
  });

  try {
    const arrayBuffersBefore = process.memoryUsage().arrayBuffers;
    const writer = await client.open({
      ...openRequest,
      maximumBytes: 100 * 1024 * 1024,
    });
    const chunk = Buffer.alloc(256 * 1024, 0x5a);
    for (let index = 0; index < 400; index += 1) {
      const write = writer.write(chunk);
      if (index === 0) {
        const started = performance.now();
        await client.request({
          op: 'content.abort',
          sessionId: 'conversation-2',
          bindingGeneration: 1,
          execTurnId: 'turn-2',
          artifactStreamKey: 'control-probe',
          capabilityToken: 'probe',
        });
        assert.ok(performance.now() - started < 100, 'control response exceeded 100 ms');
      }
      await write;
    }
    const finalized = await writer.close();
    assert.equal(finalized.byteCount, 100 * 1024 * 1024);
    assert.equal((await stat(stagingPath)).size, 100 * 1024 * 1024);
    assert.ok(
      process.memoryUsage().arrayBuffers - arrayBuffersBefore < 4 * 1024 * 1024,
      'stream retained memory proportional to the body',
    );
  } finally {
    await client.close();
    await rm(root, { recursive: true });
  }
});

test('bounds chunks, total bytes, and pending control requests', async () => {
  const client = new HostContentClient(async () => undefined);
  const pending = Array.from({ length: 8 }, (_, index) =>
    client.request({
      op: 'content.abort',
      sessionId: 'conversation-1',
      bindingGeneration: 7,
      execTurnId: 'turn-1',
      artifactStreamKey: `stream-${index}`,
      capabilityToken: 'capability',
    }),
  );
  await assert.rejects(
    client.request({
      op: 'content.abort',
      sessionId: 'conversation-1',
      bindingGeneration: 7,
      execTurnId: 'turn-1',
      artifactStreamKey: 'overflow',
      capabilityToken: 'capability',
    }),
    /capacity reached/,
  );
  await client.close();
  await Promise.all(pending.map((request) => assert.rejects(request, /transport closed/)));
});

test('closing the client closes every live staging file writer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-content-close-'));
  const stagingPath = join(root, 'grant.partial');
  await (await open(stagingPath, 'wx', 0o600)).close();
  const client = new HostContentClient(async (line) => {
    const frame = JSON.parse(line) as HarnessContentRequestMsg;
    queueMicrotask(() => response(client, frame.id, {
      op: 'content.grant',
      sessionId: openRequest.sessionId,
      artifactStreamKey: openRequest.artifactStreamKey,
      stagingPath,
      capabilityToken: 'capability',
      maximumBytes: openRequest.maximumBytes,
      expiresAt: 100,
    }));
  });

  const writer = await client.open(openRequest);
  await writer.write(Buffer.from('partial'));
  await client.close();
  await assert.rejects(writer.write(Buffer.from('late')), /closed/);
  await rm(root, { recursive: true });
});

test('times out a missing response and preserves a typed Rust failure', async () => {
  const timeoutClient = new HostContentClient(async () => undefined, 5);
  await assert.rejects(
    timeoutClient.request({
      op: 'content.abort',
      sessionId: 'conversation-1',
      bindingGeneration: 7,
      execTurnId: 'turn-1',
      artifactStreamKey: 'timeout',
      capabilityToken: 'capability',
    }),
    /timed out/,
  );
  await timeoutClient.close();

  const failureClient = new HostContentClient(async (line) => {
    const request = JSON.parse(line) as HarnessContentRequestMsg;
    const frame: HarnessContentResponseMsg = {
      t: 'content_response',
      id: request.id,
      ok: false,
      error: {
        code: 'invalid_request',
        message: 'This local output is no longer available.',
        retryable: false,
      },
    };
    queueMicrotask(() => failureClient.acceptLine(encodeFrame(frame)));
  });
  await assert.rejects(
    failureClient.request({
      op: 'content.abort',
      sessionId: 'conversation-1',
      bindingGeneration: 7,
      execTurnId: 'turn-1',
      artifactStreamKey: 'rejected',
      capabilityToken: 'capability',
    }),
    (error) => error instanceof ContentRequestError && !error.failure.retryable,
  );
  await failureClient.close();
});
