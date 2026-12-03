import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { chmodSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { WebSocketServer } from 'ws';

import { createGeminiVoiceAdapter } from '../src/voice/provider.js';
import type { AudioSubstrate } from '../src/voice/realtime/audioSubstrate.js';
import type { RealtimeSocket, RealtimeSocketFactory } from '../src/voice/realtime/socket.js';
import { createLazyDictation } from '../src/voice-input/dictationHost.js';
import type { Runtime } from '../src/voice-input/hostTypes.js';
import { DEFAULT_VOICE_API_BASE_URL, resolveVoiceApiBaseUrl } from '../src/voice-input/ossEndpoint.js';
import type { VoiceInputToHost } from '../src/voice-input/protocol.js';

function writeEndpointFile(endpointPath: string, payload: unknown, mode = 0o600): void {
  const staging = `${endpointPath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(staging, JSON.stringify(payload), { mode });
  chmodSync(staging, mode);
  renameSync(staging, endpointPath);
}

const silentSubstrate: AudioSubstrate = {
  onFrame: () => () => undefined,
  onSpeechStart: () => () => undefined,
  play: () => undefined,
  flush: () => undefined,
};

function createRecordingSocketFactory(
  seenUrls: string[],
  onClientFrame?: (raw: string, reply: (serverFrame: string) => void) => void,
): RealtimeSocketFactory {
  return (url) => {
    seenUrls.push(url);
    let closeCb: ((code: number, reason: string) => void) | null = null;
    let messageCb: ((data: string) => void) | null = null;
    let closed = false;
    const socket: RealtimeSocket = {
      bufferedAmount: 0,
      onOpen(cb) {
        queueMicrotask(() => { if (!closed) cb(); });
      },
      onMessage(cb) { messageCb = cb; },
      onError() {},
      onClose(cb) { closeCb = cb; },
      send(data) {
        if (!closed) onClientFrame?.(data, (srv) => { if (!closed) messageCb?.(srv); });
      },
      close() {
        if (closed) return;
        closed = true;
        queueMicrotask(() => closeCb?.(1000, ''));
      },
    };
    return socket;
  };
}

describe('OSS voice and dictation dynamic endpoint rebinding', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('enforces precedence and rejects symlinks, loose permissions, oversized files, and non-loopback URLs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oss-voice-ep-'));
    tempDirs.push(dir);
    const endpointPath = join(dir, 'oss-api.endpoint.json');

    assert.equal(resolveVoiceApiBaseUrl({}), DEFAULT_VOICE_API_BASE_URL);
    assert.equal(resolveVoiceApiBaseUrl({ EXEC_OSS_API_ENDPOINT_FILE: endpointPath }), DEFAULT_VOICE_API_BASE_URL);

    const managed = { EXEC_OSS_API_ENDPOINT_FILE: endpointPath, EXEC_OSS_REQUIRE_MANAGED_ENDPOINT: '1' };
    assert.throws(() => resolveVoiceApiBaseUrl(managed), /endpoint unavailable/i);
    const marker = `${endpointPath}.managed`;
    writeFileSync(marker, '1', { mode: 0o600 });
    assert.throws(() => resolveVoiceApiBaseUrl({ EXEC_OSS_API_ENDPOINT_FILE: endpointPath }), /endpoint unavailable/i);
    rmSync(marker);

    writeEndpointFile(endpointPath, { url: 'http://127.0.0.1:54111', pid: 1234, epoch: 1 });
    assert.equal(resolveVoiceApiBaseUrl(managed), 'http://127.0.0.1:54111');
    assert.equal(resolveVoiceApiBaseUrl({ EXEC_OSS_API_ENDPOINT_FILE: endpointPath }), 'http://127.0.0.1:54111');
    assert.equal(
      resolveVoiceApiBaseUrl({ EXEC_API_BASE_URL: 'https://api.exec.example', EXEC_OSS_API_ENDPOINT_FILE: endpointPath }),
      'https://api.exec.example',
    );

    if (process.platform !== 'win32') {
      chmodSync(endpointPath, 0o644);
      assert.equal(resolveVoiceApiBaseUrl({ EXEC_OSS_API_ENDPOINT_FILE: endpointPath }), DEFAULT_VOICE_API_BASE_URL);
      chmodSync(endpointPath, 0o600);
      const linkPath = join(dir, 'symlink-endpoint.json');
      symlinkSync(endpointPath, linkPath);
      assert.equal(resolveVoiceApiBaseUrl({ EXEC_OSS_API_ENDPOINT_FILE: linkPath }), DEFAULT_VOICE_API_BASE_URL);
    }

    for (const invalidPayload of [
      { url: 'http://localhost:54111', pid: 1234, epoch: 1 },
      { url: 'https://127.0.0.1:54111', pid: 1234, epoch: 1 },
      { url: 'http://127.0.0.1', pid: 1234, epoch: 1 },
      { url: 'http://127.0.0.1:0', pid: 1234, epoch: 1 },
      { url: 'http://user:pw@127.0.0.1:54111', pid: 1234, epoch: 1 },
      { url: 'http://127.0.0.1:54111/extra', pid: 1234, epoch: 1 },
      { url: 'http://127.0.0.1:54111?x=1', pid: 1234, epoch: 1 },
      { url: 'http://127.0.0.1:54111', pid: 0, epoch: 1 },
    ]) {
      writeEndpointFile(endpointPath, invalidPayload);
      assert.equal(resolveVoiceApiBaseUrl({ EXEC_OSS_API_ENDPOINT_FILE: endpointPath }), DEFAULT_VOICE_API_BASE_URL);
    }

    const oversized = join(dir, 'oversized.json');
    writeFileSync(oversized, `${' '.repeat(1100)}{"url":"http://127.0.0.1:54111","pid":1,"epoch":1}`, { mode: 0o600 });
    chmodSync(oversized, 0o600);
    assert.equal(resolveVoiceApiBaseUrl({ EXEC_OSS_API_ENDPOINT_FILE: oversized }), DEFAULT_VOICE_API_BASE_URL);
  });

  it('rebinds createRealtimeHost and createLiveInput across oss-api.endpoint.json port rotation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oss-voice-live-'));
    tempDirs.push(dir);
    const endpointPath = join(dir, 'oss-api.endpoint.json');
    const env: NodeJS.ProcessEnv = { EXEC_OSS_API_ENDPOINT_FILE: endpointPath };

    writeEndpointFile(endpointPath, { url: 'http://127.0.0.1:55101', pid: 101, epoch: 1 });
    const adapter = createGeminiVoiceAdapter({
      apiBaseUrl: () => resolveVoiceApiBaseUrl(env),
      accessToken: async () => 'oss-token-1',
    });
    assert.equal(adapter.liveUrl, 'ws://127.0.0.1:55101/v1/voice/live');

    const realtimeUrls: string[] = [];
    const realtimeHost = adapter.createRealtimeHost({
      instructions: 'Be concise.',
      socketFactory: createRecordingSocketFactory(realtimeUrls),
    });
    await realtimeHost.connect({});
    await realtimeHost.close();

    writeEndpointFile(endpointPath, { url: 'http://127.0.0.1:55202', pid: 202, epoch: 2 });
    assert.equal(adapter.liveUrl, 'ws://127.0.0.1:55202/v1/voice/live');
    await realtimeHost.connect({});
    await realtimeHost.close();
    assert.deepEqual(realtimeUrls, ['ws://127.0.0.1:55101/v1/voice/live', 'ws://127.0.0.1:55202/v1/voice/live']);

    writeEndpointFile(endpointPath, { url: 'http://127.0.0.1:55301', pid: 301, epoch: 3 });
    const liveUrls: string[] = [];
    const startedSessions: string[] = [];
    const sessionEvents = new EventEmitter();
    const liveInput = adapter.createLiveInput({
      substrate: silentSubstrate,
      voice: null,
      newId: () => `call_${startedSessions.length + 1}`,
      onSessionStarted: ({ id }) => {
        startedSessions.push(id);
        sessionEvents.emit('started', id);
      },
      onSessionEnded: () => undefined,
      onRequest: () => undefined,
      onSpeaking: () => undefined,
      onUnavailable: () => undefined,
      socketFactory: createRecordingSocketFactory(liveUrls, (raw, reply) => {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === 'object' && parsed !== null && 'type' in parsed && parsed.type === 'session.start') {
          reply(JSON.stringify({ type: 'session.started', session: { id: 'srv_sess' } }));
        }
      }),
    });

    liveInput.start();
    const firstStarted = once(sessionEvents, 'started');
    liveInput.micOpened(true);
    await firstStarted;
    await liveInput.endCall();

    writeEndpointFile(endpointPath, { url: 'http://127.0.0.1:55402', pid: 402, epoch: 4 });
    const secondStarted = once(sessionEvents, 'started');
    liveInput.micOpened(true);
    await secondStarted;
    await liveInput.stop();

    assert.deepEqual(liveUrls, ['ws://127.0.0.1:55301/v1/voice/live', 'ws://127.0.0.1:55402/v1/voice/live']);
    assert.equal(startedSessions.length, 2);
  });

  it('rebinds createLazyDictation across API restart onto a new loopback WebSocket port', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oss-dictation-rebind-'));
    tempDirs.push(dir);
    const endpointPath = join(dir, 'oss-api.endpoint.json');
    const env: NodeJS.ProcessEnv = { EXEC_OSS_API_ENDPOINT_FILE: endpointPath };

    const startDictationServer = async (transcriptText: string) => {
      const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
      await once(server, 'listening');
      const address = server.address();
      assert(typeof address === 'object' && address !== null);
      const seenPaths: string[] = [];
      server.on('connection', (ws, req) => {
        seenPaths.push(req.url ?? '');
        let currentTake = '';
        ws.on('message', (buf) => {
          const frame = JSON.parse(buf.toString('utf8')) as { type?: string; take?: string };
          if (frame.type === 'take.start' && frame.take) currentTake = frame.take;
          if (frame.type === 'take.end' && currentTake) {
            ws.send(JSON.stringify({ type: 'take.final', take: currentTake, text: transcriptText }));
          }
        });
      });
      return { server, port: address.port, seenPaths };
    };

    const serverA = await startDictationServer('first transcript');
    writeEndpointFile(endpointPath, { url: `http://127.0.0.1:${serverA.port}`, pid: 501, epoch: 1 });

    const emitted: VoiceInputToHost[] = [];
    const outputEvents = new EventEmitter();
    const runtime = {
      get apiBaseUrl(): string { return resolveVoiceApiBaseUrl(env); },
      resolveApiBaseUrl: () => resolveVoiceApiBaseUrl(env),
      engine: { onFrame: () => () => undefined },
    } as unknown as Runtime;

    const lazyDictation = createLazyDictation({
      token: async () => 'oss-local-token',
      mic: () => true,
      send: (msg) => { emitted.push(msg); outputEvents.emit('message', msg); },
      log: () => undefined,
    });

    try {
      const controller1 = lazyDictation.get(runtime);
      const take1Done = once(outputEvents, 'message');
      controller1.start('take-1', 'en');
      controller1.stop('take-1');
      await take1Done;
      assert.deepEqual(serverA.seenPaths, ['/v1/dictation/live?language=en']);

      const closePromises = [...serverA.server.clients].map((c) => {
        const closed = once(c, 'close');
        c.terminate();
        return closed;
      });
      serverA.server.close();
      await Promise.all([once(serverA.server, 'close'), ...closePromises]);

      const serverB = await startDictationServer('second transcript after restart');
      try {
        writeEndpointFile(endpointPath, { url: `http://127.0.0.1:${serverB.port}`, pid: 502, epoch: 2 });
        const controller2 = lazyDictation.get(runtime);
        assert.equal(controller1, controller2);
        const take2Done = once(outputEvents, 'message');
        controller2.start('take-2', 'fr');
        controller2.stop('take-2');
        await take2Done;

        assert.deepEqual(serverB.seenPaths, ['/v1/dictation/live?language=fr']);
        assert.deepEqual(emitted, [
          { t: 'dictation_result', take_id: 'take-1', text: 'first transcript' },
          { t: 'dictation_result', take_id: 'take-2', text: 'second transcript after restart' },
        ]);
      } finally {
        for (const client of serverB.server.clients) client.terminate();
        serverB.server.close();
        await once(serverB.server, 'close');
      }
    } finally {
      lazyDictation.dispose();
    }
  });
});
